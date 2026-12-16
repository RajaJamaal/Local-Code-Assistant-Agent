"""The request gate: does the user's request ask for files to change?

In the Phase 6 evaluation, qwen3:4b answered "hi" by reading the project's
README and doing a task it suggested, in every trial. Instructions in the
system prompt did not stop it (nor phi4-mini before it). So before the
agent starts, one short model call, decoded under a JSON schema, decides
from the user's words alone whether the request asks for changes. If it
does not, the tools that change files are withdrawn from the grammar for
the whole task.

The decision reads only the request: never the editor's context or the
files, so text planted in a file cannot unlock changes (prompt injection).
On 26 labelled requests qwen3:4b decided 24 or 25 correctly in two runs.
Every change request was recognised; each miss let a question through as a
change, which review still catches (ADR-0013). The call takes about 13 s on
the laptop, since the agent's own calls push its question out of Ollama's
cache. A shorter question saved 4 s but called every change request false.

When the call fails, changes stay allowed, and the agent's own call then
reports the problem (Ollama not running, for example).
"""

from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import Sequence
from dataclasses import dataclass

from langchain_core.language_models import BaseChatModel
from langchain_core.messages import BaseMessage, HumanMessage, SystemMessage

log = logging.getLogger(__name__)

#: The gate's question, sent as the user turn after the agent's own system
#: message: Ollama then reuses the cached system prompt for the gate and for
#: the agent's first step. A separate system prompt cost about 25 s a request.
GATE_QUESTION = """\
Before you start, decide one thing about the request below: does the user ask \
for files to be created, changed or deleted?
- true: the user asks to add, create, write, fix, change, update, rename, \
refactor, delete or otherwise modify files, including "make the tests pass" \
or "do what a file says".
- false: greetings, thanks, questions, explanations, summaries, reviews and \
suggestions, even about code or bugs, when the user does not ask to apply them.
Reply with JSON only.

Request: """

GATE_SCHEMA = {
    "type": "object",
    "properties": {"changes_files": {"type": "boolean"}},
    "required": ["changes_files"],
}


@dataclass(frozen=True)
class GateDecision:
    """The gate's answer, and what it cost."""

    changes_files: bool
    input_tokens: int = 0
    output_tokens: int = 0


def is_gate_call(messages: Sequence[BaseMessage]) -> bool:
    """Whether a model call is the gate's: test and mock models answer it themselves."""
    return (
        bool(messages)
        and isinstance(messages[-1], HumanMessage)
        and str(messages[-1].content).startswith(GATE_QUESTION)
    )


async def decide(model: BaseChatModel, system: SystemMessage, request: str) -> GateDecision:
    """Ask the model whether ``request`` asks for file changes; True when unsure.

    ``system`` is the agent's own system message, so that its cached
    processing is reused.
    """
    messages = [system, HumanMessage(content=GATE_QUESTION + request)]
    try:
        reply = await model.bind(format=GATE_SCHEMA).ainvoke(messages)
    except asyncio.CancelledError:
        raise
    except Exception:  # noqa: BLE001 - the agent's own call reports the problem
        log.debug("gate call failed", exc_info=True)
        return GateDecision(changes_files=True)
    usage = getattr(reply, "usage_metadata", None) or {}
    try:
        value = json.loads(str(reply.content)).get("changes_files")
    except (json.JSONDecodeError, AttributeError):
        value = None
    return GateDecision(
        changes_files=value if isinstance(value, bool) else True,
        input_tokens=usage.get("input_tokens", 0),
        output_tokens=usage.get("output_tokens", 0),
    )
