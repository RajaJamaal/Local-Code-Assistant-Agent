"""The chat model: Ollama, a mock for development, and readable errors."""

from __future__ import annotations

import asyncio
import json
import os
from collections.abc import AsyncIterator, Sequence
from pathlib import Path
from typing import Any, Literal

import httpx
import ollama
from langchain_core.callbacks import AsyncCallbackManagerForLLMRun, CallbackManagerForLLMRun
from langchain_core.language_models import BaseChatModel
from langchain_core.messages import AIMessage, AIMessageChunk, BaseMessage, HumanMessage
from langchain_core.outputs import ChatGeneration, ChatGenerationChunk, ChatResult
from langchain_ollama import ChatOllama

from lca.agent.gate import is_gate_call

DEFAULT_MODEL = "qwen3:4b"
DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434"

#: Set to 1 to answer every task at once without a model, for example to
#: work on the VS Code extension without Ollama.
MOCK_ENV = "LCA_MOCK_MODEL"
#: With ``LCA_MOCK_MODEL=1``, a JSON file of replies for the mock to play in order.
SCRIPT_ENV = "LCA_MOCK_SCRIPT"


def ollama_url(base_url: str | None = None) -> str:
    """The Ollama server in use: the argument, then ``OLLAMA_HOST``, then the default."""
    return base_url or os.environ.get("OLLAMA_HOST") or DEFAULT_OLLAMA_URL


def create_chat_model(
    model: str,
    *,
    temperature: float,
    context_window: int,
    max_output_tokens: int,
    base_url: str | None = None,
    keep_alive: str | None = None,
    seed: int | None = None,
    think: bool | None = None,
) -> BaseChatModel:
    """The chat model for ``model``, or the mock when ``LCA_MOCK_MODEL=1``.

    ``seed`` makes sampling repeatable. ``think`` turns a reasoning model's
    thinking on or off; None leaves the model's default.
    """
    if os.environ.get(MOCK_ENV) == "1":
        script = os.environ.get(SCRIPT_ENV)
        return ScriptedChatModel.from_file(Path(script)) if script else EchoChatModel()
    return ChatOllama(
        model=model,
        temperature=temperature,
        base_url=ollama_url(base_url),
        num_ctx=context_window,
        num_predict=max_output_tokens,
        keep_alive=keep_alive,
        seed=seed,
        reasoning=think,
    )


async def warm_up(
    model: str,
    system_prompt: str,
    *,
    context_window: int,
    keep_alive: str | None,
    base_url: str | None = None,
) -> None:
    """Load ``model`` and have Ollama process ``system_prompt``, without an answer.

    Ollama keeps the last prompt in its cache, so the next chat, which starts
    with the same system prompt, skips that part. ``num_ctx`` must match the
    chats' or Ollama reloads the model.
    """
    client = ollama.AsyncClient(host=ollama_url(base_url))
    await client.chat(
        model=model,
        messages=[{"role": "system", "content": system_prompt}],
        options={"num_ctx": context_window, "num_predict": 1},
        keep_alive=keep_alive,
    )


def model_error_code(exc: BaseException) -> Literal["ollama_unreachable", "model_missing"] | None:
    """What kind of model failure ``exc`` is, for an editor to offer the right next step.

    None when it is neither of the two the user can fix from the editor.
    """
    if isinstance(exc, httpx.ConnectError | ConnectionError):
        return "ollama_unreachable"
    if isinstance(exc, ollama.ResponseError) and exc.status_code == 404:
        return "model_missing"
    return None


def describe_model_error(exc: BaseException, model: str, base_url: str | None = None) -> str:
    """A message for the user that says what failed and what to do about it."""
    url = ollama_url(base_url)
    if isinstance(exc, httpx.ConnectError | ConnectionError):
        return (
            f"Cannot reach Ollama at {url}. Start Ollama (for example "
            "`sudo systemctl start ollama`), then try again."
        )
    if isinstance(exc, httpx.TimeoutException):
        return f"Ollama at {url} did not answer in time."
    if isinstance(exc, ollama.ResponseError):
        if exc.status_code == 404:
            return (
                f"Ollama has no model named '{model}'. Install it with "
                f"`ollama pull {model}`, or choose an installed model."
            )
        return f"Ollama returned an error ({exc.status_code}): {exc.error}"
    return f"The model call failed: {type(exc).__name__}: {exc}"


class EchoChatModel(BaseChatModel):
    """Answers every task at once by echoing it, without calling a model.

    It replies in the format the strategy asks for: JSON when a schema is
    bound, plain text otherwise. Streamed, the reply comes in small chunks a
    few milliseconds apart, so streaming can be seen without a model.
    """

    @property
    def _llm_type(self) -> str:
        return "echo"

    def _generate(
        self,
        messages: list[BaseMessage],
        stop: list[str] | None = None,
        run_manager: CallbackManagerForLLMRun | None = None,
        **kwargs: Any,
    ) -> ChatResult:
        content = self._reply(messages, kwargs)
        return ChatResult(generations=[ChatGeneration(message=AIMessage(content=content))])

    async def _astream(
        self,
        messages: list[BaseMessage],
        stop: list[str] | None = None,
        run_manager: AsyncCallbackManagerForLLMRun | None = None,
        **kwargs: Any,
    ) -> AsyncIterator[ChatGenerationChunk]:
        content = self._reply(messages, kwargs)
        for start in range(0, len(content), 24):
            await asyncio.sleep(0.005)
            yield ChatGenerationChunk(message=AIMessageChunk(content=content[start : start + 24]))

    def _reply(self, messages: list[BaseMessage], kwargs: dict[str, Any]) -> str:
        if is_gate_call(kwargs):
            return json.dumps({"changes_files": True})  # the mock keeps every tool
        task = next((str(m.content) for m in reversed(messages) if isinstance(m, HumanMessage)), "")
        answer = f"[mock] {task}"
        if "format" in kwargs:
            return json.dumps({"action": "final_answer", "answer": answer})
        return answer

    def bind_tools(self, tools: Sequence[Any], **kwargs: Any) -> EchoChatModel:
        return self


class ScriptedChatModel(EchoChatModel):
    """Plays a fixed list of replies, then echoes like :class:`EchoChatModel`.

    For end-to-end tests of the server and the extension without Ollama: a
    reply can be an action, such as a ``write_file``, so a test sees the
    whole flow. Each agent builds its own model, so every chat starts the
    script from the beginning.
    """

    replies: list[str]
    position: int = 0

    @classmethod
    def from_file(cls, path: Path) -> ScriptedChatModel:
        """Replies from a JSON list: a string is sent as it is, anything else as JSON."""
        items = json.loads(path.read_text(encoding="utf-8"))
        if not isinstance(items, list):
            raise ValueError(f"{path}: expected a JSON list of replies")
        return cls(replies=[i if isinstance(i, str) else json.dumps(i) for i in items])

    def _reply(self, messages: list[BaseMessage], kwargs: dict[str, Any]) -> str:
        if is_gate_call(kwargs):
            return super()._reply(messages, kwargs)  # the script plays the agent's steps only
        if self.position < len(self.replies):
            self.position += 1
            return self.replies[self.position - 1]
        return super()._reply(messages, kwargs)
