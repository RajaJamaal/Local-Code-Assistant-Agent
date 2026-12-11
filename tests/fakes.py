"""Test doubles shared by the test suite."""

import json
from collections.abc import Sequence
from typing import Any

from langchain_core.callbacks import CallbackManagerForLLMRun
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage, BaseMessage
from langchain_core.outputs import ChatGeneration, ChatResult
from pydantic import Field


class FakeChatModel(BaseChatModel):
    """A chat model that replays scripted replies and records what it was sent.

    Each call to the model takes the next item from ``responses``: an
    ``AIMessage`` is returned, an exception is raised. Running out of
    responses fails the test, so a script that loops forever cannot hang.

    Everything the agent tells the model is kept for assertions: the
    constructor arguments (``init_kwargs``), tools passed to ``bind_tools``
    (``bound_tools``), the messages of every call (``calls``) and the extra
    arguments of every call, such as a JSON schema (``call_kwargs``).
    """

    # Any, not AIMessage | Exception: pydantic would try to coerce an exception into a message.
    responses: list[Any]
    calls: list[list[BaseMessage]] = Field(default_factory=list)
    bound_tools: list[Any] = Field(default_factory=list)
    init_kwargs: dict[str, Any] = Field(default_factory=dict)
    call_kwargs: list[dict[str, Any]] = Field(default_factory=list)

    @property
    def _llm_type(self) -> str:
        return "fake-chat-model"

    def _generate(
        self,
        messages: list[BaseMessage],
        stop: list[str] | None = None,
        run_manager: CallbackManagerForLLMRun | None = None,
        **kwargs: Any,
    ) -> ChatResult:
        self.calls.append(list(messages))
        self.call_kwargs.append(dict(kwargs))
        if not self.responses:
            raise AssertionError("FakeChatModel ran out of scripted responses")
        response = self.responses.pop(0)
        if isinstance(response, Exception):
            raise response
        return ChatResult(generations=[ChatGeneration(message=response)])

    def bind_tools(self, tools: Sequence[Any], **kwargs: Any) -> "FakeChatModel":
        self.bound_tools.extend(tools)
        return self


def tool_call(name: str, call_id: str = "call_1", **args: Any) -> AIMessage:
    """A native tool call: a model reply that asks for one tool."""
    return AIMessage(content="", tool_calls=[{"name": name, "args": args, "id": call_id}])


def action(name: str, **args: Any) -> AIMessage:
    """A constrained reply: one JSON object naming the action and its arguments."""
    return AIMessage(content=json.dumps({"action": name, **args}))


def final(answer: str) -> AIMessage:
    """A constrained reply that ends the task."""
    return action("final_answer", answer=answer)
