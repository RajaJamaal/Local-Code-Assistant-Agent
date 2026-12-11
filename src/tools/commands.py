"""Run a program in the workspace: no shell, an allowlist, approval, limits.

Replaces ``execute_command``, which passed model-written text to a shell
behind a substring blocklist (audit SEC-1). See ADR-0008.

- The program and its arguments are a list. Nothing is interpreted by a
  shell, so ``>``, ``;``, ``&&`` and ``$(...)`` are plain arguments.
- The program must be a bare name on the allowlist; paths such as
  ``./x`` or ``/bin/sh`` are refused.
- Each command needs approval. The default approver refuses everything,
  so commands are off until a caller supplies one (Phase 4 asks the user).
- It runs in the workspace root with a timeout and capped output.
"""

from __future__ import annotations

import shutil
import subprocess
from collections.abc import Callable
from dataclasses import dataclass, field

from langchain_core.tools import BaseTool, StructuredTool

from src.sandbox import Workspace

#: Called with the full command, such as ``["pytest", "-q"]``; returns True to allow it.
Approver = Callable[[list[str]], bool]

DEFAULT_ALLOWED_PROGRAMS = frozenset(
    {"python", "python3", "pytest", "ruff", "mypy", "git", "node", "npm"}
)
DEFAULT_TIMEOUT_SECONDS = 60.0
DEFAULT_MAX_OUTPUT_BYTES = 64 * 1024


def deny_all(command: list[str]) -> bool:
    """The default approver: no command runs."""
    return False


@dataclass(frozen=True)
class CommandRunner:
    """Runs approved, allowlisted programs inside a workspace."""

    workspace: Workspace
    approve: Approver = deny_all
    allowed_programs: frozenset[str] = field(default=DEFAULT_ALLOWED_PROGRAMS)
    timeout_seconds: float = DEFAULT_TIMEOUT_SECONDS
    max_output_bytes: int = DEFAULT_MAX_OUTPUT_BYTES

    def run(self, program: str, args: list[str] | None = None) -> str:
        """Run ``program`` with ``args`` and describe the outcome for the model."""
        args = list(args or [])
        if not program or "/" in program or "\\" in program:
            return f"Error: '{program}' must be a program name, not a path."
        if program not in self.allowed_programs:
            allowed = ", ".join(sorted(self.allowed_programs))
            return f"Error: '{program}' is not an allowed program. Allowed: {allowed}."
        executable = shutil.which(program)
        if executable is None:
            return f"Error: '{program}' is not installed."
        command = [program, *args]
        if not self.approve(command):
            return f"Error: the user did not approve running {command}."
        try:
            result = subprocess.run(  # noqa: S603 - a list, no shell, allowlisted and approved
                [executable, *args],
                cwd=self.workspace.root,
                stdin=subprocess.DEVNULL,
                capture_output=True,
                timeout=self.timeout_seconds,
                check=False,
            )
        except subprocess.TimeoutExpired:
            return f"Error: {command} timed out after {self.timeout_seconds:g} seconds."
        stdout = self._cap(result.stdout)
        stderr = self._cap(result.stderr)
        if result.returncode == 0:
            return f"Command {command} succeeded:\n{stdout}"
        return f"Command {command} failed (exit code {result.returncode}):\n{stderr or stdout}"

    def _cap(self, data: bytes) -> str:
        text = data[: self.max_output_bytes].decode("utf-8", errors="replace")
        if len(data) > self.max_output_bytes:
            text += f"\n[output cut at {self.max_output_bytes} bytes]"
        return text

    def as_tool(self) -> BaseTool:
        """This runner as a LangChain tool named ``run_command``."""

        # The parameter is not called `args`: pydantic reserves that name.
        def run_command(program: str, arguments: list[str] | None = None) -> str:
            """Run an allowed program in the workspace, after the user approves.

            ``program`` is a name such as ``pytest``; ``arguments`` is a list of
            arguments. No shell is used.
            """
            return self.run(program, arguments)

        return StructuredTool.from_function(run_command)
