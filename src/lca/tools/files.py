"""File tools for the agent, confined to one workspace by lca.sandbox.

Each tool returns text for the model: the result, or a message starting
with ``Error:``. Commands are not here: see lca.tools.commands, which is off
by default.

A small model cannot be trusted to rewrite a whole file: asked to add a
function to a file, phi4-mini wrote just the new function, even after
reading the file, which deleted the rest of it. So changes are made small:

- ``edit_file`` replaces one exact, unique piece of text, or, given an
  empty ``old_text``, adds text at the end: the usual way to add a
  function, and what phi4-mini reaches for;
- ``write_file`` creates a file, and replaces an existing one only after
  ``read_file`` has read it in the same task.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

from langchain_core.tools import BaseTool, StructuredTool

from lca.sandbox import SandboxError, Workspace


@dataclass
class FileToolState:
    """What the file tools remember during one task."""

    #: Files the model has read or written, so it may replace them.
    seen: set[Path] = field(default_factory=set)
    #: Files changed, relative to the workspace, in the order first changed.
    written: list[str] = field(default_factory=list)

    def reset(self) -> None:
        """Forget everything, at the start of a new task."""
        self.seen.clear()
        self.written.clear()

    def record_write(self, workspace: Workspace, path: Path) -> None:
        """Note that ``path`` was written."""
        self.seen.add(path)
        relative = workspace.relative(path)
        if relative not in self.written:
            self.written.append(relative)


def make_file_tools(workspace: Workspace, state: FileToolState | None = None) -> list[BaseTool]:
    """The file tools offered to the agent, bound to ``workspace``.

    ``state`` records the files read or written; reset it between tasks.
    ``run_command`` is deliberately absent: it needs an approver, which
    Phase 4 provides.
    """
    state = state if state is not None else FileToolState()

    def list_directory(directory_path: str) -> str:
        """List the files and folders in a folder of the project. Use "." for the top."""
        try:
            names = workspace.list_dir(directory_path)
        except SandboxError as exc:
            return f"Error: {exc}"
        except FileNotFoundError:
            return f"Error: Directory '{directory_path}' not found."
        except NotADirectoryError:
            return f"Error: '{directory_path}' is not a folder."
        except OSError as exc:
            return f"Error listing '{directory_path}': {exc}"
        return f"Directory '{directory_path}':\n" + "\n".join(names)

    def read_file(file_path: str) -> str:
        """Read a text file in the project and return its content."""
        try:
            content = workspace.read_text(file_path)
        except SandboxError as exc:
            return f"Error: {exc}"
        except FileNotFoundError:
            return f"Error: File '{file_path}' not found."
        except IsADirectoryError:
            return f"Error: '{file_path}' is a folder."
        except (OSError, UnicodeDecodeError) as exc:
            return f"Error reading '{file_path}': {exc}"
        state.seen.add(workspace.resolve(file_path))
        return content

    def write_file(file_path: str, content: str) -> str:
        """Create a new text file, or replace a whole file you have read, with the content given."""
        try:
            target = workspace.resolve(file_path)
            if target.exists() and target not in state.seen:
                return (
                    f"Error: '{file_path}' already exists. Read it with read_file first, "
                    "then write its complete new content, keeping what should stay."
                )
            written = workspace.write_text(target, content)
        except SandboxError as exc:
            return f"Error: {exc}"
        except OSError as exc:
            return f"Error writing '{file_path}': {exc}"
        state.record_write(workspace, written)
        return f"Successfully wrote to '{file_path}'"

    def edit_file(file_path: str, old_text: str, new_text: str) -> str:
        """Replace old_text, copied exactly from the file, with new_text.
        If old_text is empty, add new_text at the end of the file.
        """
        try:
            target = workspace.resolve(file_path)
            if not old_text:
                existing = workspace.read_text(target) if target.exists() else ""
                workspace.write_text(target, _append(existing, new_text, target.suffix))
                state.record_write(workspace, target)
                return f"Successfully added to the end of '{file_path}'"
            existing = workspace.read_text(target)
            count = existing.count(old_text)
            if count == 0:
                return (
                    f"Error: old_text was not found in '{file_path}'. "
                    "Read the file and copy the text exactly, spaces included."
                )
            if count > 1:
                return (
                    f"Error: old_text appears {count} times in '{file_path}'. "
                    "Include more of the surrounding lines so that it appears once."
                )
            workspace.write_text(target, existing.replace(old_text, new_text, 1))
            state.record_write(workspace, target)
        except SandboxError as exc:
            return f"Error: {exc}"
        except FileNotFoundError:
            return f"Error: File '{file_path}' not found."
        except (OSError, UnicodeDecodeError) as exc:
            return f"Error editing '{file_path}': {exc}"
        return f"Successfully edited '{file_path}'"

    functions = (list_directory, read_file, write_file, edit_file)
    return [StructuredTool.from_function(f) for f in functions]


def _append(existing: str, addition: str, suffix: str) -> str:
    """``addition`` after ``existing``, separated by a blank line, two in Python (PEP 8)."""
    addition = addition.strip("\n") + "\n"
    if not existing.strip():
        return addition
    separator = "\n\n\n" if suffix == ".py" else "\n\n"
    return existing.rstrip("\n") + separator + addition
