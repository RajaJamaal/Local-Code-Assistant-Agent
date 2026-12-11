"""The agent loop: model step, tool step, until a final answer or a limit.

A LangGraph graph with two nodes. The model node asks the model for its next
action through the tool-calling strategy; the tool node runs the requested
tools inside the workspace and returns their results to the model. The loop
ends when the model answers, after ``max_steps`` model steps, or when more
than ``max_tool_errors`` actions have failed.

Every outcome is reported as it is: a run that hits a limit, or whose model
call fails, returns ``success=False`` with an error message (audit BUG-3).
Progress is reported as ``AgentEvent`` objects while the run goes on.
"""

from __future__ import annotations

import logging
import operator
import time
from collections.abc import Callable, Sequence
from dataclasses import asdict, dataclass, field
from typing import Annotated, Any, Literal, TypedDict

from langchain_core.language_models import BaseChatModel
from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage
from langchain_core.tools import BaseTool
from langgraph.graph import END, StateGraph
from pydantic import ValidationError

from lca.agent.budget import TokenBudget, estimate_tokens
from lca.agent.models import DEFAULT_MODEL, create_chat_model, describe_model_error
from lca.agent.prompt import system_message, task_message
from lca.agent.strategies import (
    FinalAnswer,
    InvalidReply,
    StrategyName,
    ToolRequest,
    create_strategy,
)
from lca.sandbox import Workspace
from lca.tools.files import make_file_tools

log = logging.getLogger(__name__)

EventKind = Literal[
    "context_cut", "model_step", "tool_call", "tool_result", "invalid_reply", "answer", "failure"
]


@dataclass(frozen=True)
class AgentConfig:
    """Settings for one agent."""

    model: str = DEFAULT_MODEL
    strategy: StrategyName = "constrained"
    temperature: float = 0.1
    #: Model steps per task, each one model call. A task such as "add a
    #: function to a file" needs three: read, write, answer.
    max_steps: int = 8
    #: Failed actions tolerated per task; one more ends the task.
    max_tool_errors: int = 3
    #: Token limits for the prompt, the context, tool results and the reply.
    budget: TokenBudget = TokenBudget()
    #: The Ollama server; by default ``OLLAMA_HOST`` or http://127.0.0.1:11434.
    base_url: str | None = None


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
    steps: int = 0
    tool_errors: int = 0
    files_written: list[str] = field(default_factory=list)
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
        payload.update(
            steps=self.steps,
            tool_errors=self.tool_errors,
            files_written=self.files_written,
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
    events: list[AgentEvent] = field(default_factory=list)
    files_written: list[str] = field(default_factory=list)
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
    a fake model. One agent can run many tasks, one at a time.
    """

    def __init__(
        self,
        workspace: Workspace,
        config: AgentConfig | None = None,
        *,
        model: BaseChatModel | None = None,
        tools: Sequence[BaseTool] | None = None,
    ) -> None:
        self.workspace = workspace
        self.config = config or AgentConfig()
        self.tools = list(tools) if tools is not None else make_file_tools(workspace)
        self.strategy = create_strategy(self.config.strategy, self.tools)
        self.model = model or create_chat_model(
            self.config.model,
            temperature=self.config.temperature,
            context_window=self.config.budget.context_window,
            max_output_tokens=self.config.budget.max_output_tokens,
            base_url=self.config.base_url,
        )
        self.system = system_message(self.tools, self.strategy)

    def run(
        self,
        task: str,
        context: str | None = None,
        on_event: Callable[[AgentEvent], None] | None = None,
    ) -> AgentResult:
        """Carry out ``task`` and report the outcome; never raises for model errors."""
        run = _Run(on_event)
        started = time.monotonic()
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
        graph = self._graph(run)
        try:
            final = graph.invoke(initial, {"recursion_limit": 2 * self.config.max_steps + 4})
        except Exception as exc:
            log.debug("run failed", exc_info=True)
            error = describe_model_error(exc, self.config.model, self.config.base_url)
            run.emit("failure", 0, error=error)
            return self._result(run, started, success=False, error=error)

        outcome = final["outcome"]
        state = {"steps": final["steps"], "tool_errors": final["tool_errors"]}
        if outcome == "answered":
            return self._result(run, started, success=True, answer=final["answer"], **state)
        if outcome == "step_limit":
            error = f"Stopped after {self.config.max_steps} steps without a final answer."
        else:
            error = (
                f"Stopped after {final['tool_errors']} failed actions. The last: {run.last_error}"
            )
        run.emit("failure", final["steps"], error=error)
        return self._result(run, started, success=False, error=error, **state)

    def _result(self, run: _Run, started: float, **fields: Any) -> AgentResult:
        return AgentResult(
            files_written=run.files_written,
            input_tokens=run.input_tokens,
            output_tokens=run.output_tokens,
            elapsed_seconds=time.monotonic() - started,
            events=run.events,
            **fields,
        )

    def _graph(self, run: _Run) -> Any:
        config = self.config
        strategy = self.strategy
        bound = strategy.bind(self.model)
        tools = {tool.name: tool for tool in self.tools}

        def over_budget(errors: int) -> Outcome | None:
            return "error_budget" if errors > config.max_tool_errors else None

        def model_step(state: State) -> dict[str, Any]:
            if state["steps"] >= config.max_steps:
                return {"outcome": "step_limit"}
            step = state["steps"] + 1
            started = time.monotonic()
            reply = bound.invoke(strategy.render(config.budget.trim(state["messages"])))
            if not isinstance(reply, AIMessage):
                reply = AIMessage(content=reply.content)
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
                run.emit("answer", step, answer=decision.text)
                return {
                    "steps": step,
                    "outcome": "answered",
                    "answer": decision.text,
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

        def tool_step(state: State) -> dict[str, Any]:
            request = state["messages"][-1]
            assert isinstance(request, AIMessage)  # noqa: S101 - the graph routes only tool calls here
            step = state["steps"]
            errors = state["tool_errors"]
            results: list[BaseMessage] = []
            for call in request.tool_calls:
                req = ToolRequest(call["name"], call["args"], call["id"] or f"call_{step}")
                run.emit("tool_call", step, name=req.name, args=req.args)
                output = _execute(tools, req)
                ok = not output.startswith("Error")
                if ok and req.name == "write_file":
                    run.files_written.append(str(req.args.get("file_path")))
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
