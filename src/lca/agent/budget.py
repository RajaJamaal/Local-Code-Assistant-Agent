"""A token budget, so a prompt fits the model and stays fast on a CPU.

On the target laptop the model reads about 14 prompt tokens per second, and
its context window is 4,096 tokens (audit PERF-1). The budget caps what goes
into a prompt:

- the editor's context for a task, such as ``@`` files and the selection;
- each tool result, such as a file the model reads;
- the whole conversation: when it no longer fits, the oldest tool results
  and the long arguments of earlier actions are replaced by a short note.

Tokens are estimated from characters. phi4-mini averaged 4.2 characters per
token on English prose and on Python code; 3.5 is used, so the estimate is
about 20% high, which leaves a margin. See ADR-0004.
"""

from __future__ import annotations

import json
import math
from collections.abc import Sequence
from dataclasses import dataclass

from langchain_core.messages import AIMessage, BaseMessage, ToolMessage

CHARS_PER_TOKEN = 3.5
REMOVED = "[removed to fit the token budget]"


def estimate_tokens(text: str) -> int:
    """A slightly high estimate of the tokens in ``text``."""
    return math.ceil(len(text) / CHARS_PER_TOKEN)


def _message_tokens(message: BaseMessage) -> int:
    content = message.content if isinstance(message.content, str) else json.dumps(message.content)
    tokens = estimate_tokens(content)
    if isinstance(message, AIMessage) and message.tool_calls and not content:
        tokens += estimate_tokens(json.dumps([call["args"] for call in message.tool_calls]))
    return tokens + 4  # the chat template's markers around each message


@dataclass(frozen=True)
class TokenBudget:
    """Token limits for one model."""

    #: The model's context window: prompt and reply together.
    context_window: int = 4096
    #: The longest reply. A file the model writes must fit in one reply.
    max_output_tokens: int = 1024
    #: The editor's context for one task.
    max_context_tokens: int = 1024
    #: One tool result, such as the content of a file.
    max_observation_tokens: int = 1024

    @property
    def max_prompt_tokens(self) -> int:
        """What is left of the window for the prompt once the reply is reserved."""
        return self.context_window - self.max_output_tokens

    def fit(self, text: str, max_tokens: int, what: str) -> str:
        """``text``, cut to about ``max_tokens`` with a note saying so."""
        limit = int(max_tokens * CHARS_PER_TOKEN)
        if len(text) <= limit:
            return text
        # The note's own length, with up to 9 digits, comes out of the limit.
        kept = max(limit - len(what) - 80, 0)
        left_out = len(text) - kept
        note = f"[{what} cut here to fit the token budget; {left_out} characters left out]"
        return f"{text[:kept]}\n{note}"

    def fit_context(self, context: str | None) -> str | None:
        """The editor's context, cut to ``max_context_tokens``."""
        return self.fit(context, self.max_context_tokens, "Context") if context else context

    def fit_observation(self, text: str) -> str:
        """A tool result, cut to ``max_observation_tokens``."""
        return self.fit(text, self.max_observation_tokens, "Result")

    def trim(self, messages: Sequence[BaseMessage]) -> list[BaseMessage]:
        """The conversation, shortened from the oldest end until it fits.

        The system message, the task and the latest message are always kept
        whole. Messages are changed only when the conversation is too long,
        because any change ends the prefix Ollama can reuse from its cache.
        """
        trimmed = list(messages)
        total = sum(_message_tokens(m) for m in trimmed)
        for index in range(2, len(trimmed) - 1):
            if total <= self.max_prompt_tokens:
                break
            before = _message_tokens(trimmed[index])
            trimmed[index] = _shorten(trimmed[index])
            total -= before - _message_tokens(trimmed[index])
        return trimmed


def _shorten(message: BaseMessage) -> BaseMessage:
    """A tool result or an action without its long text."""
    if isinstance(message, ToolMessage):
        return message.model_copy(update={"content": REMOVED})
    if isinstance(message, AIMessage) and message.tool_calls:
        calls = [
            {**call, "args": {k: _short_value(v) for k, v in call["args"].items()}}
            for call in message.tool_calls
        ]
        return message.model_copy(update={"content": "", "tool_calls": calls})
    return message


def _short_value(value: object) -> object:
    return REMOVED if isinstance(value, str) and len(value) > 200 else value
