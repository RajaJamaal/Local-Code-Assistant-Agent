"""How the model asks for a tool: constrained JSON or native tool calls.

With ``phi4-mini`` on Ollama, native tool calls failed 0 of 3 times, while a
reply constrained by a JSON schema with one ``anyOf`` branch per tool, the
action name as a constant and every argument required, worked 4 of 4 times
(audit CORE-2). Constrained JSON is therefore the default; native tool calls
remain for models whose tool calls Ollama parses. See ADR-0002.

A strategy does three things:

- ``bind`` prepares the model, with a JSON schema or with bound tools.
- ``render`` turns the conversation into the messages the model sees.
- ``parse`` reads the model's reply as tool requests, a final answer, or an
  invalid reply to report back to the model.
"""

from __future__ import annotations

import json
import re
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Any, Literal, Protocol

from langchain_core.language_models import BaseChatModel, LanguageModelInput
from langchain_core.messages import AIMessage, BaseMessage, HumanMessage, ToolMessage
from langchain_core.runnables import Runnable
from langchain_core.tools import BaseTool

StrategyName = Literal["constrained", "native"]
STRATEGIES: tuple[StrategyName, ...] = ("constrained", "native")

#: The pseudo-action that ends the task in constrained mode.
FINAL_ANSWER = "final_answer"


@dataclass(frozen=True)
class ToolRequest:
    """The model asks to run tool ``name`` with ``args``."""

    name: str
    args: dict[str, Any]
    id: str


@dataclass(frozen=True)
class FinalAnswer:
    """The model is done and answers the user."""

    text: str


@dataclass(frozen=True)
class InvalidReply:
    """The reply could not be understood; ``reason`` is told to the model."""

    reason: str


Decision = list[ToolRequest] | FinalAnswer | InvalidReply


class ToolCallingStrategy(Protocol):
    """One way for a model to choose its next action."""

    name: StrategyName

    def instructions(self) -> str:
        """Rules about the reply format, added to the system prompt."""
        ...

    def actions(self) -> list[tuple[str, str]]:
        """Pseudo-actions to list next to the tools, as (signature, description)."""
        ...

    def bind(
        self, model: BaseChatModel, exclude: frozenset[str] = frozenset()
    ) -> Runnable[LanguageModelInput, BaseMessage]:
        """The model, prepared to reply in this strategy's format.

        Tools named in ``exclude`` are not offered for this reply: the agent
        withdraws an action that would only repeat itself. ``final_answer`` in
        ``exclude`` withdraws the final answer where the format allows it.
        """
        ...

    def render(self, messages: Sequence[BaseMessage]) -> list[BaseMessage]:
        """The conversation as this strategy shows it to the model."""
        ...

    def parse(self, reply: AIMessage, step: int) -> Decision:
        """What the model asked for in ``reply``."""
        ...

    def answer_text(self, partial: str) -> str | None:
        """The final answer's text so far, from a reply still being written.

        None while the reply is not, or not yet known to be, a final answer.
        """
        ...


def _argument_schema(spec: dict[str, Any]) -> dict[str, Any]:
    """A tool argument's JSON schema without the keys a grammar does not need."""
    return {key: value for key, value in spec.items() if key not in {"title", "default"}}


def action_schema(tools: Sequence[BaseTool], *, final_answer: bool = True) -> dict[str, Any]:
    """The JSON schema a constrained reply must match.

    One ``anyOf`` branch per tool plus one for the final answer, unless
    ``final_answer`` is false. ``action``
    comes first and is a constant, so the model commits to an action before
    writing its arguments, and every argument is required, because the model
    otherwise ends the object early (CORE-2).
    """
    branches = []
    for tool in tools:
        properties: dict[str, Any] = {"action": {"const": tool.name}}
        for arg, spec in tool.args.items():
            properties[arg] = _argument_schema(spec)
        branches.append(
            {
                "type": "object",
                "properties": properties,
                "required": list(properties),
                "additionalProperties": False,
            }
        )
    if final_answer or not branches:
        branches.append(
            {
                "type": "object",
                "properties": {"action": {"const": FINAL_ANSWER}, "answer": {"type": "string"}},
                "required": ["action", "answer"],
                "additionalProperties": False,
            }
        )
    return {"anyOf": branches}


def _text(message: BaseMessage) -> str:
    content = message.content
    return content if isinstance(content, str) else json.dumps(content)


@dataclass
class ConstrainedJson:
    """The model replies with one JSON object, decoded under a JSON schema."""

    tools: Sequence[BaseTool]
    name: StrategyName = "constrained"
    schema: dict[str, Any] = field(init=False)

    def __post_init__(self) -> None:
        self.schema = action_schema(self.tools)
        self._names = [tool.name for tool in self.tools]

    def instructions(self) -> str:
        return (
            "Reply with one JSON object that names the action and gives all its "
            'arguments, for example {"action": "read_file", "file_path": "README.md"}.'
        )

    def actions(self) -> list[tuple[str, str]]:
        return [(f"{FINAL_ANSWER}(answer)", "Answer the user and stop.")]

    def bind(
        self, model: BaseChatModel, exclude: frozenset[str] = frozenset()
    ) -> Runnable[LanguageModelInput, BaseMessage]:
        """Constrained decoding: a withdrawn tool is not in the grammar, so it cannot be chosen.

        The final answer is withdrawn only while some tool is still offered.
        """
        if not exclude:
            return model.bind(format=self.schema)
        offered = [tool for tool in self.tools if tool.name not in exclude]
        return model.bind(format=action_schema(offered, final_answer=FINAL_ANSWER not in exclude))

    def render(self, messages: Sequence[BaseMessage]) -> list[BaseMessage]:
        """Tool calls become the JSON the model wrote; results become user turns.

        Ollama's chat template for phi4-mini renders earlier tool calls as
        broken JSON (CORE-2), so the history uses plain turns only.
        """
        rendered: list[BaseMessage] = []
        for message in messages:
            if isinstance(message, AIMessage) and message.tool_calls:
                text = _text(message)
                if not text:
                    call = message.tool_calls[0]
                    text = json.dumps({"action": call["name"], **call["args"]})
                rendered.append(AIMessage(content=text))
            elif isinstance(message, ToolMessage):
                rendered.append(
                    HumanMessage(content=f"Result of {message.name}:\n{_text(message)}")
                )
            else:
                rendered.append(message)
        return rendered

    def parse(self, reply: AIMessage, step: int) -> Decision:
        text = _text(reply).strip()
        try:
            data = json.loads(text)
        except json.JSONDecodeError:
            return InvalidReply("Your reply was not a complete JSON object.")
        if not isinstance(data, dict):
            return InvalidReply("Your reply must be a JSON object.")
        action = data.pop("action", None)
        if action == FINAL_ANSWER:
            answer = data.get("answer")
            if not isinstance(answer, str):
                return InvalidReply('A final_answer needs an "answer" string.')
            return FinalAnswer(answer)
        if action not in self._names:
            choices = ", ".join([*self._names, FINAL_ANSWER])
            return InvalidReply(f"Unknown action {action!r}. Choose one of: {choices}.")
        return [ToolRequest(name=action, args=data, id=f"call_{step}")]

    def answer_text(self, partial: str) -> str | None:
        """Decodes the ``answer`` string of a ``final_answer`` reply as it is written.

        The schema puts ``action`` first, so a reply that is a final answer is
        known as soon as ``"answer": "`` appears.
        """
        match = _FINAL_ANSWER_START.match(partial)
        return _partial_json_string(partial[match.end() :]) if match else None


@dataclass
class NativeToolCalls:
    """The model uses Ollama's own tool calls, through ``bind_tools``."""

    tools: Sequence[BaseTool]
    name: StrategyName = "native"

    def instructions(self) -> str:
        return "Call a tool when you need one. When you are done, answer in plain text."

    def actions(self) -> list[tuple[str, str]]:
        return []

    def bind(
        self, model: BaseChatModel, exclude: frozenset[str] = frozenset()
    ) -> Runnable[LanguageModelInput, BaseMessage]:
        """Native tool calls: a withdrawn tool is not offered. The final answer is
        plain text, so it cannot be withdrawn."""
        return model.bind_tools([tool for tool in self.tools if tool.name not in exclude])

    def render(self, messages: Sequence[BaseMessage]) -> list[BaseMessage]:
        return list(messages)

    def parse(self, reply: AIMessage, step: int) -> Decision:
        if reply.tool_calls:
            return [
                ToolRequest(
                    name=call["name"], args=call["args"], id=call["id"] or f"call_{step}_{i}"
                )
                for i, call in enumerate(reply.tool_calls)
            ]
        if reply.invalid_tool_calls:
            error = reply.invalid_tool_calls[0].get("error") or "it could not be parsed"
            return InvalidReply(f"Your tool call was invalid: {error}.")
        return FinalAnswer(_text(reply))

    def answer_text(self, partial: str) -> str | None:
        """Plain text is the answer; a tool call carries none."""
        return partial


_FINAL_ANSWER_START = re.compile(
    r'\s*\{\s*"action"\s*:\s*"' + FINAL_ANSWER + r'"\s*,\s*"answer"\s*:\s*"'
)
_ESCAPES = {'"': '"', "\\": "\\", "/": "/", "b": "\b", "f": "\f", "n": "\n", "r": "\r", "t": "\t"}


def _partial_json_string(body: str) -> str:
    """The text of a JSON string from just after its opening quote, complete or not.

    Stops at the closing quote, or before an escape sequence that is not
    complete yet.
    """
    out: list[str] = []
    i = 0
    while i < len(body):
        char = body[i]
        if char == '"':
            break
        if char != "\\":
            out.append(char)
            i += 1
            continue
        if i + 1 >= len(body):
            break
        code = body[i + 1]
        if code == "u":
            digits = body[i + 2 : i + 6]
            if len(digits) < 4:
                break
            out.append(chr(int(digits, 16)))
            i += 6
            continue
        out.append(_ESCAPES.get(code, code))
        i += 2
    return "".join(out)


def create_strategy(name: StrategyName, tools: Sequence[BaseTool]) -> ToolCallingStrategy:
    """The strategy called ``name``, for ``tools``."""
    if name == "constrained":
        return ConstrainedJson(tools)
    if name == "native":
        return NativeToolCalls(tools)
    raise ValueError(f"Unknown tool-calling strategy: {name!r}")
