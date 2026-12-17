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
change, which review still catches (ADR-0013).

The gate's instructions are part of the agent's system prompt, and its call
sends only the system prompt and the request. Without editor context, that
is exactly the prompt of the agent's first step, so Ollama processes it once
for both, and the gate costs little more than its short reply. With the
question in the user turn, which the agent's own calls pushed out of
Ollama's cache, the gate took about 13 s on the laptop (ADR-0014).

When the call fails, changes stay allowed, and the agent's own call then
reports the problem (Ollama not running, for example).
"""

from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from langchain_core.language_models import BaseChatModel
from langchain_core.messages import HumanMessage, SystemMessage

log = logging.getLogger(__name__)

#: The gate's instructions, at the end of the agent's system prompt (see
#: lca.agent.prompt), where Ollama keeps them cached from one request to the
#: next. The wording was measured: a version half as long called every
#: change request false.
GATE_INSTRUCTIONS = """\
Before your first action you are asked once, in the format \
{"changes_files": true or false}, whether the user's message asks for files \
to be created, changed or deleted:
- true: the user asks to add, create, write, fix, change, update, rename, \
refactor, delete or otherwise modify files, including "make the tests pass" \
or "do what a file says".
- false: greetings, thanks, questions, explanations, summaries, reviews and \
suggestions, even about code or bugs, when the user does not ask to apply \
them. Only reading actions are then offered."""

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


def is_gate_call(kwargs: Mapping[str, Any]) -> bool:
    """Whether a model call, given its keyword arguments, is the gate's: test and
    mock models answer it themselves. Its messages are those of the agent's
    first step, so only the reply format tells it apart."""
    return kwargs.get("format") == GATE_SCHEMA


async def decide(model: BaseChatModel, system: SystemMessage, request: str) -> GateDecision:
    """Ask the model whether ``request`` asks for file changes; True when unsure.

    ``system`` is the agent's own system message, which holds the gate's
    instructions (GATE_INSTRUCTIONS). The request is sent as the agent's
    first step sends it without context, so Ollama processes it once.
    """
    messages = [system, HumanMessage(content=request)]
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
