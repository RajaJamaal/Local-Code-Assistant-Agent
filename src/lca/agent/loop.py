"""The agent loop: model step, tool step, until a final answer or a limit.

A LangGraph graph with two nodes. The model node asks the model for its next
action through the tool-calling strategy; the tool node runs the requested
tools inside the workspace and returns their results to the model. The loop
ends when the model answers, after ``max_steps`` model steps, or when more
than ``max_tool_errors`` actions have failed.

Every outcome is reported as it is: a run that hits a limit, or whose model
call fails, returns ``success=False`` with an error message (audit BUG-3).
Progress is reported as ``AgentEvent`` objects while the run goes on.

The loop is async. The model's reply is streamed, and the text of a final
answer is passed to ``on_text`` as it arrives. Cancelling the task that
awaits ``arun`` closes the connection to Ollama, which stops generating, and
the run returns ``cancelled=True`` (audit PERF-2).
"""

from __future__ import annotations

import asyncio
import json
import logging
import operator
import time
from collections.abc import Callable, Sequence
from dataclasses import asdict, dataclass, field
from typing import Annotated, Any, Literal, TypedDict

from langchain_core.language_models import BaseChatModel
from langchain_core.messages import (
    AIMessage,
    AIMessageChunk,
    BaseMessage,
    HumanMessage,
    ToolMessage,
    message_chunk_to_message,
)
from langchain_core.tools import BaseTool
from langchain_ollama import ChatOllama
from langgraph.graph import END, StateGraph
from pydantic import ValidationError

from lca.agent import gate
from lca.agent.budget import TokenBudget, estimate_tokens
from lca.agent.models import (
    DEFAULT_MODEL,
    create_chat_model,
    describe_model_error,
    model_error_code,
    warm_up,
)
from lca.agent.prompt import system_message, task_message
from lca.agent.strategies import (
    FINAL_ANSWER,
    FinalAnswer,
    InvalidReply,
    StrategyName,
    ToolRequest,
    create_strategy,
)
from lca.sandbox import Workspace
from lca.tools.commands import Approver, CommandRunner
from lca.tools.files import Change, FileToolState, make_file_tools

log = logging.getLogger(__name__)

#: The error of a run the user stopped.
STOPPED = "Stopped by the user."

EventKind = Literal[
    "context_cut", "model_step", "tool_call", "tool_result", "invalid_reply", "answer", "failure"
]

#: Why a run failed, sent with the error so that an editor can offer the right
#: next step without matching the message's text (docs/protocol.md).
FailureCode = Literal["ollama_unreachable", "model_missing", "step_limit", "tool_errors", "stopped"]

#: What the user lets a chat do (ADR-0024): ``edit`` may change files once the
#: request gate finds that the request asks for it; ``ask`` only reads and answers.
Mode = Literal["ask", "edit"]
MODES: tuple[Mode, ...] = ("ask", "edit")


@dataclass(frozen=True)
class AgentConfig:
    """Settings for one agent."""

    model: str = DEFAULT_MODEL
    strategy: StrategyName = "constrained"
    temperature: float = 0.1
    #: Model steps per task, each one model call. A task such as "add a
    #: function to a file" needs three: read, write, answer.
    max_steps: int = 10
    #: Failed actions tolerated per task; one more ends the task.
    max_tool_errors: int = 3
    #: Token limits for the prompt, the context, tool results and the reply.
    budget: TokenBudget = TokenBudget()
    #: The Ollama server; by default ``OLLAMA_HOST`` or http://127.0.0.1:11434.
    base_url: str | None = None
    #: How long Ollama keeps the model loaded after a request. Loading it
    #: takes seconds to minutes on a laptop; Ollama's own default is 5 minutes.
    keep_alive: str = "30m"
    #: Propose file changes for review instead of writing them (ADR-0006).
    review_changes: bool = False
    #: Sampling seed, for repeatable runs such as evaluations; None is random.
    seed: int | None = None
    #: Thinking for reasoning models such as qwen3. Off by default: on a laptop
    #: CPU it costs minutes per step (ADR-0012). Models that cannot think accept
    #: it too. None leaves the model's own default.
    think: bool | None = False
    #: Ask the model first whether the request asks for file changes, and
    #: withdraw the tools that change files when it does not (lca.agent.gate).
    gate: bool = True
    #: In ``ask`` mode only the tools that read are offered and the gate is not
    #: asked: the user has said that nothing changes. The system prompt is the
    #: same in both modes, so the prompt Ollama has cached serves both (ADR-0024).
    mode: Mode = "edit"


@dataclass(frozen=True)
class AgentEvent:
    """Something that happened during a run, for progress and for logs."""

    kind: EventKind
    step: int
    data: dict[str, Any] = field(default_factory=dict)


@dataclass
class AgentResult:
    """The outcome of one task."""

    success: bool
    answer: str | None = None
    error: str | None = None
    #: Why it failed, when the reason is one of :data:`FailureCode`.
    error_code: FailureCode | None = None
    #: True when the run was stopped by the user; ``success`` is then False.
    cancelled: bool = False
    steps: int = 0
    tool_errors: int = 0
    files_written: list[str] = field(default_factory=list)
    #: In review mode, the changes proposed instead of written.
    changes: list[Change] = field(default_factory=list)
    #: Problems the task's changes leave in Python code. An answer given with
    #: problems ends with them too, so that the user sees them (ADR-0014).
    problems: list[str] = field(default_factory=list)
    input_tokens: int = 0
    output_tokens: int = 0
    elapsed_seconds: float = 0.0
    events: list[AgentEvent] = field(default_factory=list)

    def to_json(self) -> dict[str, Any]:
        """The result as the CLI prints it with ``--json``, without the events."""
        payload: dict[str, Any] = {"success": self.success}
        if self.success:
            payload["response"] = self.answer
        else:
            payload["error"] = self.error
        if self.cancelled:
            payload["cancelled"] = True
        payload.update(
            steps=self.steps,
            tool_errors=self.tool_errors,
            files_written=self.files_written,
            **({"changes": [asdict(change) for change in self.changes]} if self.changes else {}),
            **({"problems": self.problems} if self.problems else {}),
            usage={
                "input_tokens": self.input_tokens,
                "output_tokens": self.output_tokens,
                "total_tokens": self.input_tokens + self.output_tokens,
            },
            elapsed_seconds=round(self.elapsed_seconds, 2),
        )
        return payload


Outcome = Literal["answered", "step_limit", "error_budget"]


class State(TypedDict):
    """The graph's state."""

    messages: Annotated[list[BaseMessage], operator.add]
    steps: int
    tool_errors: int
    outcome: Outcome | None
    answer: str | None


@dataclass
class _Run:
    """What one run records besides the graph's state."""

    on_event: Callable[[AgentEvent], None] | None
    on_text: Callable[[str], None] | None = None
    events: list[AgentEvent] = field(default_factory=list)
    input_tokens: int = 0
    output_tokens: int = 0
    last_error: str | None = None

    def emit(self, kind: EventKind, step: int, **data: Any) -> None:
        event = AgentEvent(kind, step, data)
        self.events.append(event)
        log.debug("event %s", asdict(event))
        if self.on_event is not None:
            self.on_event(event)


class Agent:
    """A coding agent confined to one workspace.

    ``model`` and ``tools`` default to Ollama and the file tools; tests pass
    a fake model. Given an ``approver``, the agent can also run commands with
    ``run_command``, each one only if the approver allows it (ADR-0008). One
    agent can run many tasks, one at a time.
    """

    def __init__(
        self,
        workspace: Workspace,
        config: AgentConfig | None = None,
        *,
        model: BaseChatModel | None = None,
        tools: Sequence[BaseTool] | None = None,
        approver: Approver | None = None,
    ) -> None:
        self.workspace = workspace
        self.config = config or AgentConfig()
        self._files = FileToolState(review=self.config.review_changes)
        self.tools = list(tools) if tools is not None else make_file_tools(workspace, self._files)
        if approver is not None:
            self.tools.append(CommandRunner(workspace, approve=approver).as_tool())
        self.strategy = create_strategy(self.config.strategy, self.tools)
        self.model = model or create_chat_model(
            self.config.model,
            temperature=self.config.temperature,
            context_window=self.config.budget.context_window,
            max_output_tokens=self.config.budget.max_output_tokens,
            base_url=self.config.base_url,
            keep_alive=self.config.keep_alive,
            seed=self.config.seed,
            think=self.config.think,
        )
        self.system = system_message(self.tools, self.strategy, gate=self._gated())

    async def warm_up(self) -> None:
        """Load the model and cache the system prompt in Ollama; nothing for other models."""
        if not isinstance(self.model, ChatOllama):
            return
        await warm_up(
            self.config.model,
            self.system.text,
            context_window=self.config.budget.context_window,
            keep_alive=self.config.keep_alive,
            base_url=self.config.base_url,
        )

    def run(
        self,
        task: str,
        context: str | None = None,
        on_event: Callable[[AgentEvent], None] | None = None,
        on_text: Callable[[str], None] | None = None,
    ) -> AgentResult:
        """Carry out ``task``: ``arun`` for callers without an event loop."""
        return asyncio.run(self.arun(task, context, on_event=on_event, on_text=on_text))

    async def arun(
        self,
        task: str,
        context: str | None = None,
        *,
        on_event: Callable[[AgentEvent], None] | None = None,
        on_text: Callable[[str], None] | None = None,
    ) -> AgentResult:
        """Carry out ``task`` and report the outcome; never raises for model errors.

        ``on_event`` receives progress events, ``on_text`` the final answer's
        text as the model writes it. Cancel the awaiting task to stop the run.
        """
        run = _Run(on_event, on_text)
        started = time.monotonic()
        self._files.reset()
        budget = self.config.budget
        fitted = budget.fit_context(context)
        if context and fitted != context:
            run.emit(
                "context_cut",
                0,
                tokens=estimate_tokens(context),
                limit=budget.max_context_tokens,
            )
        initial: State = {
            "messages": [self.system, task_message(task, fitted)],
            "steps": 0,
            "tool_errors": 0,
            "outcome": None,
            "answer": None,
        }
        try:
            locked = await self._gate(task, run)
        except asyncio.CancelledError:
            run.emit("failure", 0, error=STOPPED, cancelled=True, code="stopped")
            return self._result(
                run, started, success=False, cancelled=True, error=STOPPED, error_code="stopped"
            )
        graph = self._graph(run, locked)
        try:
            final = await graph.ainvoke(initial, {"recursion_limit": 2 * self.config.max_steps + 4})
        except asyncio.CancelledError:
            run.emit("failure", 0, error=STOPPED, cancelled=True, code="stopped")
            return self._result(
                run, started, success=False, cancelled=True, error=STOPPED, error_code="stopped"
            )
        except Exception as exc:
            log.debug("run failed", exc_info=True)
            error = describe_model_error(exc, self.config.model, self.config.base_url)
            model_code = model_error_code(exc)
            run.emit("failure", 0, error=error, **({"code": model_code} if model_code else {}))
            return self._result(run, started, success=False, error=error, error_code=model_code)

        outcome = final["outcome"]
        state = {"steps": final["steps"], "tool_errors": final["tool_errors"]}
        if outcome == "answered":
            return self._result(run, started, success=True, answer=final["answer"], **state)
        code: FailureCode
        if outcome == "step_limit":
            code = "step_limit"
            error = f"Stopped after {self.config.max_steps} steps without a final answer."
        else:
            code = "tool_errors"
            error = (
                f"Stopped after {final['tool_errors']} failed actions. The last: {run.last_error}"
            )
        run.emit("failure", final["steps"], error=error, code=code)
        return self._result(run, started, success=False, error=error, error_code=code, **state)

    def _result(self, run: _Run, started: float, **fields: Any) -> AgentResult:
        return AgentResult(
            files_written=[] if self._files.review else list(self._files.written),
            changes=self._files.changes,
            problems=list(self._files.problems),
            input_tokens=run.input_tokens,
            output_tokens=run.output_tokens,
            elapsed_seconds=time.monotonic() - started,
            events=run.events,
            **fields,
        )

    def _gated(self) -> bool:
        """Whether the request gate runs: it is on and there are tools that change files."""
        return self.config.gate and any(tool.name in CHANGE_TOOLS for tool in self.tools)

    async def _gate(self, task: str, run: _Run) -> frozenset[str]:
        """The tools withdrawn for the whole task.

        In Ask mode, every tool but those that only read, without a model call.
        In Edit mode, the tools that change files, unless the user's request asks
        for changes (lca.agent.gate).
        """
        if self.config.mode == "ask":
            return frozenset(tool.name for tool in self.tools if tool.name not in READ_ONLY_TOOLS)
        if not self._gated():
            return frozenset()
        changing = CHANGE_TOOLS.intersection(tool.name for tool in self.tools)
        started = time.monotonic()
        decision = await gate.decide(self.model, self.system, task)
        run.input_tokens += decision.input_tokens
        run.output_tokens += decision.output_tokens
        run.emit(
            "model_step",
            0,
            seconds=round(time.monotonic() - started, 2),
            input_tokens=decision.input_tokens or None,
            output_tokens=decision.output_tokens or None,
        )
        return frozenset() if decision.changes_files else frozenset(changing)

    def _graph(self, run: _Run, locked: frozenset[str] = frozenset()) -> Any:
        config = self.config
        strategy = self.strategy
        tools = {tool.name: tool for tool in self.tools}
        # A small model that has repeated an action tends to copy its own reply
        # until it runs out of steps, whatever it is told. So a repeat is not
        # run, and its tool is withdrawn from the grammar until something
        # changes (Phase 7). A read repeats if nothing changed since; a file
        # change repeats if it was ever tried with the same arguments.
        taken: set[str] = set()
        tried: set[str] = set()
        withdrawn: set[str] = set()
        # Told that its change broke the code, the model answered that all was
        # well. So while the task's changes leave problems in Python code
        # (lca.tools.diagnostics), the final answer is withdrawn too, until
        # the last step, so that a task always ends (ADR-0014).
        files = self._files

        def over_budget(errors: int) -> Outcome | None:
            return "error_budget" if errors > config.max_tool_errors else None

        async def model_step(state: State) -> dict[str, Any]:
            if state["steps"] >= config.max_steps:
                return {"outcome": "step_limit"}
            step = state["steps"] + 1
            started = time.monotonic()
            held = {FINAL_ANSWER} if files.problems and step < config.max_steps else set()
            bound = strategy.bind(self.model, exclude=locked | withdrawn | held)
            reply = await _stream_reply(
                bound, strategy.render(config.budget.trim(state["messages"])), strategy, run
            )
            usage = reply.usage_metadata
            input_tokens = usage["input_tokens"] if usage else None
            output_tokens = usage["output_tokens"] if usage else None
            run.input_tokens += input_tokens or 0
            run.output_tokens += output_tokens or 0
            run.emit(
                "model_step",
                step,
                seconds=round(time.monotonic() - started, 2),
                input_tokens=input_tokens,
                output_tokens=output_tokens,
            )
            decision = strategy.parse(reply, step)
            if isinstance(decision, FinalAnswer):
                answer = decision.text
                if files.problems:
                    # The user hears of what is still broken, whatever the model says.
                    note = REMAINING_PROBLEMS + "".join(f"\n- {p}" for p in files.problems)
                    answer += note
                    if run.on_text is not None:
                        run.on_text(note)
                run.emit("answer", step, answer=answer)
                return {
                    "steps": step,
                    "outcome": "answered",
                    "answer": answer,
                    "messages": [AIMessage(content=reply.content)],
                }
            if isinstance(decision, InvalidReply):
                errors = state["tool_errors"] + 1
                run.last_error = decision.reason
                run.emit("invalid_reply", step, reason=decision.reason, reply=reply.content)
                return {
                    "steps": step,
                    "tool_errors": errors,
                    "outcome": over_budget(errors),
                    "messages": [
                        AIMessage(content=reply.content),
                        HumanMessage(content=f"Error: {decision.reason} Try again."),
                    ],
                }
            calls = [{"name": r.name, "args": r.args, "id": r.id} for r in decision]
            return {
                "steps": step,
                "messages": [AIMessage(content=reply.content, tool_calls=calls)],
            }

        async def tool_step(state: State) -> dict[str, Any]:
            request = state["messages"][-1]
            assert isinstance(request, AIMessage)  # noqa: S101 - the graph routes only tool calls here
            step = state["steps"]
            errors = state["tool_errors"]
            results: list[BaseMessage] = []
            for call in request.tool_calls:
                req = ToolRequest(call["name"], call["args"], call["id"] or f"call_{step}")
                run.emit("tool_call", step, name=req.name, args=req.args)
                key = json.dumps([req.name, req.args], sort_keys=True, default=str)
                if req.name in locked:
                    # The grammar keeps a locked tool out of constrained replies; a
                    # native tool call, or the mock model, can still name one.
                    output = LOCKED_TOOL.format(name=req.name)
                    errors += 1
                    run.last_error = output
                    run.emit("tool_result", step, name=req.name, ok=False, output=output)
                    results.append(ToolMessage(content=output, name=req.name, tool_call_id=req.id))
                    continue
                if key in taken or key in tried:
                    output = REPEATED_ACTION.format(name=req.name)
                    withdrawn.add(req.name)
                    run.emit("tool_result", step, name=req.name, ok=True, output=output)
                    results.append(ToolMessage(content=output, name=req.name, tool_call_id=req.id))
                    continue
                # In a thread: run_command can wait for the user's approval.
                output = await asyncio.to_thread(_execute, tools, req)
                ok = not output.startswith("Error")
                if req.name in READ_ONLY_TOOLS:
                    taken.add(key)
                else:
                    if req.name in CHANGE_TOOLS:
                        tried.add(key)
                    if ok:
                        # A change, or a command, can change what a read returns.
                        taken.clear()
                        withdrawn.clear()
                if not ok:
                    errors += 1
                    run.last_error = output
                run.emit("tool_result", step, name=req.name, ok=ok, output=output[:500])
                results.append(
                    ToolMessage(
                        content=config.budget.fit_observation(output),
                        name=req.name,
                        tool_call_id=req.id,
                    )
                )
            return {"messages": results, "tool_errors": errors, "outcome": over_budget(errors)}

        def after_model(state: State) -> str:
            if state["outcome"]:
                return END
            last = state["messages"][-1]
            return "tools" if isinstance(last, AIMessage) and last.tool_calls else "model"

        def after_tools(state: State) -> str:
            return END if state["outcome"] else "model"

        graph = StateGraph(State)
        graph.add_node("model", model_step)
        graph.add_node("tools", tool_step)
        graph.set_entry_point("model")
        graph.add_conditional_edges(
            "model", after_model, {"tools": "tools", "model": "model", END: END}
        )
        graph.add_conditional_edges("tools", after_tools, {"model": "model", END: END})
        return graph.compile()


async def _stream_reply(
    model: Any, messages: list[BaseMessage], strategy: Any, run: _Run
) -> AIMessage:
    """The model's reply, streamed; a final answer's text goes to ``run.on_text`` as it comes."""
    reply: AIMessageChunk | None = None
    sent = 0
    async for chunk in model.astream(messages):
        reply = chunk if reply is None else reply + chunk
        if run.on_text is None:
            continue
        text = strategy.answer_text(reply.text)
        if text is not None and len(text) > sent:
            run.on_text(text[sent:])
            sent = len(text)
    if reply is None:
        return AIMessage(content="")
    message = message_chunk_to_message(reply)
    return message if isinstance(message, AIMessage) else AIMessage(content=message.content)


#: Tools that only read: taking one again with the same arguments, with no
#: change in between, returns what the model already has.
READ_ONLY_TOOLS = frozenset({"read_file", "list_directory"})
#: Tools that change files: the same change is never tried twice.
CHANGE_TOOLS = frozenset({"write_file", "edit_file"})
#: Added to a final answer given while the task's changes leave problems in
#: Python code, so that the user sees them whatever the model says.
REMAINING_PROBLEMS = "\n\nThese problems remain in the changed code:"
#: The reply to a tool withdrawn for the whole task: by Ask mode or by the gate.
LOCKED_TOOL = (
    "Error: {name} is not available for this request, so nothing was run. "
    "Use one of the actions offered."
)
REPEATED_ACTION = (
    "You already took exactly this {name} action: its result is above, and taking it "
    "again would give the same. {name} is not offered again until something changes."
)


def _execute(tools: dict[str, BaseTool], request: ToolRequest) -> str:
    """Run one tool and return its result, or an error message for the model."""
    tool = tools.get(request.name)
    if tool is None:
        return f"Error: there is no tool named '{request.name}'. Available: {', '.join(tools)}."
    try:
        return str(tool.invoke(request.args))
    except ValidationError as exc:
        problems = "; ".join(f"{'.'.join(map(str, e['loc']))}: {e['msg']}" for e in exc.errors())
        return f"Error: wrong arguments for {request.name}: {problems}"
    except Exception as exc:
        log.debug("tool %s failed", request.name, exc_info=True)
        return f"Error: {request.name} failed: {exc}"
