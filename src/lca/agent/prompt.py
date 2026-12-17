"""The prompt: a fixed system message, then the task with its context.

The system message depends only on the tools and the strategy, so it is the
same, byte for byte, on every request. Ollama keeps the start of the last
prompt in its cache, so a stable prefix is processed once instead of on
every request, which matters at about 14 prompt tokens per second on the
target CPU (audit PERF-1). Everything that changes comes after it.
"""

from __future__ import annotations

from collections.abc import Sequence

from langchain_core.messages import HumanMessage, SystemMessage
from langchain_core.tools import BaseTool

from lca.agent.gate import GATE_INSTRUCTIONS
from lca.agent.strategies import ToolCallingStrategy

SYSTEM_TEMPLATE = """\
You are a coding agent working in the user's project folder. You complete the \
user's task one action at a time, and you see the result of each action.

Actions:
{actions}

Rules:
- Paths are relative to the project folder, for example "hello.py" or "utils/math_ops.py".
- Read a file before you change it. Never guess what a file contains.
- To change part of a file, or to add code at its end, use edit_file.
- Use write_file only for a new file, or to rewrite a whole file you have read.
- When the task is done, or cannot be done, answer the user and say what you did.
- {format_rule}"""


def _summary(text: str) -> str:
    """A docstring's first paragraph, on one line."""
    return " ".join(text.strip().split("\n\n")[0].split())


def system_message(
    tools: Sequence[BaseTool], strategy: ToolCallingStrategy, *, gate: bool = False
) -> SystemMessage:
    """The fixed system message, listing every action the model can take.

    With ``gate``, it ends with the request gate's instructions
    (lca.agent.gate), so that Ollama keeps them cached with the rest.
    """
    lines = [
        f"- {tool.name}({', '.join(tool.args)}): {_summary(tool.description)}" for tool in tools
    ]
    lines += [f"- {signature}: {description}" for signature, description in strategy.actions()]
    content = SYSTEM_TEMPLATE.format(actions="\n".join(lines), format_rule=strategy.instructions())
    if gate:
        content += "\n\n" + GATE_INSTRUCTIONS
    return SystemMessage(content=content)


def task_message(task: str, context: str | None = None) -> HumanMessage:
    """The user's task, after any context from the editor."""
    if context and context.strip():
        return HumanMessage(content=f"Context from the editor:\n{context.strip()}\n\nTask: {task}")
    return HumanMessage(content=task)
