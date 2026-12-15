"""Test doubles shared by the test suite."""

import asyncio
import json
from collections.abc import AsyncIterator, Sequence
from typing import Any

from langchain_core.callbacks import AsyncCallbackManagerForLLMRun, CallbackManagerForLLMRun
from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.messages import AIMessage, AIMessageChunk, BaseMessage
from langchain_core.outputs import ChatGeneration, ChatGenerationChunk, ChatResult
from pydantic import Field

from lca.agent.gate import is_gate_call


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
    #: Seconds between streamed chunks, to test cancellation.
    chunk_delay: float = 0.0
    calls: list[list[BaseMessage]] = Field(default_factory=list)
    bound_tools: list[Any] = Field(default_factory=list)
    init_kwargs: dict[str, Any] = Field(default_factory=dict)
    call_kwargs: list[dict[str, Any]] = Field(default_factory=list)
    #: What the request gate (lca.agent.gate) hears; it is answered here, not
    #: from ``responses``, and its calls are kept apart in ``gate_calls``.
    gate_allows_changes: bool = True
    gate_calls: list[list[BaseMessage]] = Field(default_factory=list)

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
        return ChatResult(generations=[ChatGeneration(message=self._next(messages, kwargs))])

    async def _astream(
        self,
        messages: list[BaseMessage],
        stop: list[str] | None = None,
        run_manager: AsyncCallbackManagerForLLMRun | None = None,
        **kwargs: Any,
    ) -> AsyncIterator[ChatGenerationChunk]:
        """The scripted reply in chunks of 5 characters; a tool call comes whole."""
        response = self._next(messages, kwargs)
        if response.tool_calls:
            chunk = AIMessageChunk(
                content=response.text,
                tool_call_chunks=[
                    {"name": c["name"], "args": json.dumps(c["args"]), "id": c["id"], "index": i}
                    for i, c in enumerate(response.tool_calls)
                ],
                usage_metadata=response.usage_metadata,
            )
            yield ChatGenerationChunk(message=chunk)
            return
        text = response.text
        pieces = [text[i : i + 5] for i in range(0, len(text), 5)] or [""]
        for n, piece in enumerate(pieces):
            await asyncio.sleep(self.chunk_delay)
            last = n == len(pieces) - 1
            usage = response.usage_metadata if last else None
            yield ChatGenerationChunk(message=AIMessageChunk(content=piece, usage_metadata=usage))

    def _next(self, messages: list[BaseMessage], kwargs: dict[str, Any]) -> AIMessage:
        if is_gate_call(messages):
            self.gate_calls.append(list(messages))
            return AIMessage(content=json.dumps({"changes_files": self.gate_allows_changes}))
        self.calls.append(list(messages))
        self.call_kwargs.append(dict(kwargs))
        if not self.responses:
            raise AssertionError("FakeChatModel ran out of scripted responses")
        response = self.responses.pop(0)
        if isinstance(response, Exception):
            raise response
        return response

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
