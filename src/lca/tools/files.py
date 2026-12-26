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

In review mode (ADR-0006) nothing is written: each write becomes a
:class:`Change` for the user to apply or reject in the editor. Later reads,
listings and edits in the same task see the proposed content, so a task
that writes a file and then edits it still works.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path

from langchain_core.tools import BaseTool, StructuredTool

from lca.sandbox import SandboxError, Workspace
from lca.tools.diagnostics import format_problems, task_problems

#: The character JSON's ``\u0000`` decodes to. No text file has a use for it,
#: and Python cannot parse a file that contains one.
NUL = "\x00"


@dataclass(frozen=True)
class Change:
    """A file change proposed in review mode, not yet written."""

    #: The path relative to the workspace, with forward slashes.
    path: str
    #: The content the agent saw before its first change; None for a new file.
    original: str | None
    #: The proposed content.
    content: str


@dataclass
class FileToolState:
    """What the file tools remember during one task.

    With ``review`` set, writes are kept in :attr:`changes` instead of being
    written, and the tools read through them.
    """

    review: bool = False
    #: Files the model has read or written, so it may replace them.
    seen: set[Path] = field(default_factory=set)
    #: Files changed, relative to the workspace, in the order first changed.
    written: list[str] = field(default_factory=list)
    #: Proposed changes in review mode, by resolved path, in the order first changed.
    pending: dict[Path, Change] = field(default_factory=dict)
    #: Each changed file's content before the task first changed it, None for
    #: a new file, in the order first changed. Kept in both modes, so the
    #: checks can tell the problems a task introduced from those already there.
    originals: dict[Path, str | None] = field(default_factory=dict)
    #: The problems the task's changes have introduced, as the last change
    #: reported them (lca.tools.diagnostics); empty when there are none.
    problems: list[str] = field(default_factory=list)

    def reset(self) -> None:
        """Forget everything, at the start of a new task."""
        self.seen.clear()
        self.written.clear()
        self.pending.clear()
        self.originals.clear()
        self.problems.clear()

    @property
    def changes(self) -> list[Change]:
        """The proposed changes, in the order the files were first changed.

        A file written back to its original content is left out: nothing changed.
        """
        return [change for change in self.pending.values() if change.content != change.original]

    def record_write(self, workspace: Workspace, path: Path) -> None:
        """Note that ``path`` was written."""
        self.seen.add(path)
        relative = workspace.relative(path)
        if relative not in self.written:
            self.written.append(relative)

    def exists(self, target: Path) -> bool:
        """Whether ``target`` exists, counting proposed new files."""
        return target in self.pending or target.exists()

    def read(self, workspace: Workspace, target: Path) -> str:
        """The content of ``target``, proposed or on disk."""
        if target in self.pending:
            return self.pending[target].content
        return workspace.read_text(target)

    def write(self, workspace: Workspace, target: Path, content: str) -> None:
        """Write ``content``, or in review mode propose it."""
        workspace.encode(content)  # the size limit, checked before anything is recorded
        if target not in self.originals:
            self.originals[target] = workspace.read_text(target) if target.exists() else None
        if not self.review:
            workspace.write_text(target, content)
        else:
            relative = workspace.relative(target)
            self.pending[target] = Change(relative, self.originals[target], content)
        self.record_write(workspace, target)

    def list_dir(self, workspace: Workspace, directory: str) -> list[str]:
        """Names in ``directory``, with the files and folders proposed in it."""
        target = workspace.resolve(directory)
        proposed = {
            path.relative_to(target).parts[0]
            for path in self.pending
            if path.is_relative_to(target) and path != target
        }
        if not target.exists() and proposed:
            return sorted(proposed)
        return sorted(set(workspace.list_dir(target)) | proposed)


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
            names = state.list_dir(workspace, directory_path)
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
            content = state.read(workspace, workspace.resolve(file_path))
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

    def done(written: str, proposed: str) -> str:
        """What the model hears after a change: whether it is only proposed, and the
        problems the task's changes have introduced in Python code, which
        lca.tools.diagnostics finds and :attr:`FileToolState.problems` keeps."""
        if state.review:
            # Told "The user reviews it before anything is written", qwen3:4b
            # took the change as not yet made and tried it again, once on a
            # path that does not exist (ADR-0018). "Successfully" made
            # phi4-mini tell the user a file was updated, so it stays out.
            # Not told of the diff, it copied the whole file into its answer
            # and got it wrong there (ADR-0019).
            message = (
                f"{proposed} That step is done: "
                "the user reviews the change in a diff after you answer."
            )
        else:
            message = written
        state.problems = task_problems(workspace, state)
        return message + format_problems(state.problems)

    def write_file(file_path: str, content: str) -> str:
        """Create a new text file, or replace a whole file you have read, with the content given."""
        try:
            target = workspace.resolve(file_path)
            if NUL in content:
                return _nul_refused(file_path)
            if state.exists(target) and target not in state.seen:
                return (
                    f"Error: '{file_path}' already exists. Read it with read_file first, "
                    "then write its complete new content, keeping what should stay."
                )
            state.write(workspace, target, content)
        except SandboxError as exc:
            return f"Error: {exc}"
        except (OSError, UnicodeDecodeError) as exc:
            return f"Error writing '{file_path}': {exc}"
        return done(
            f"Successfully wrote to '{file_path}'",
            f"Proposed new content for '{file_path}'.",
        )

    def edit_file(file_path: str, old_text: str, new_text: str) -> str:
        """Replace old_text, copied exactly from the file, with new_text.
        If old_text is empty, add new_text at the end of the file.
        """
        try:
            target = workspace.resolve(file_path)
            if NUL in new_text:
                return _nul_refused(file_path)
            if not old_text:
                if not state.exists(target):
                    # A mistyped path would otherwise become a new file; in the
                    # extension, a stray proposal such as 'math' beside 'math_ops.py'.
                    return (
                        f"Error: File '{file_path}' not found. edit_file changes an existing "
                        "file; to create a file, use write_file."
                    )
                existing = state.read(workspace, target)
                state.write(workspace, target, _append(existing, new_text, target.suffix))
                return done(
                    f"Successfully added to the end of '{file_path}'",
                    f"Proposed an addition to the end of '{file_path}'.",
                )
            existing = state.read(workspace, target)
            count = existing.count(old_text)
            loose = _loose_replace(existing, old_text, new_text) if count == 0 else None
            if loose is not None:
                state.write(workspace, target, loose)
                return done(
                    f"Successfully edited '{file_path}' (old_text matched apart from spacing)",
                    f"Proposed an edit to '{file_path}' (old_text matched apart from spacing).",
                )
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
            state.write(workspace, target, existing.replace(old_text, new_text, 1))
        except SandboxError as exc:
            return f"Error: {exc}"
        except FileNotFoundError:
            return f"Error: File '{file_path}' not found."
        except (OSError, UnicodeDecodeError) as exc:
            return f"Error editing '{file_path}': {exc}"
        return done(f"Successfully edited '{file_path}'", f"Proposed an edit to '{file_path}'.")

    functions = (list_directory, read_file, write_file, edit_file)
    return [StructuredTool.from_function(f) for f in functions]


def _nul_refused(file_path: str) -> str:
    """The reply to a change whose text has a NUL character, which is refused.

    Moving ``slugify`` into a new file, qwen3:4b wrote ``[^a-z0-9]+`` as
    ``[^\\u0000-\\u0100a-z0-9]+``. JSON decodes ``\\u0000`` to a NUL
    character, which Python cannot parse, and the model kept copying it into
    each edit until its steps ran out (ADR-0022). A text file has no use for
    one, so the change is refused before it is written or proposed.
    """
    return (
        f"Error: '{file_path}' was not changed: the text has a NUL character (\\u0000), "
        "which a text file cannot contain. Write it again without one, copying any code "
        "exactly as read_file showed it."
    )


def _append(existing: str, addition: str, suffix: str) -> str:
    """``addition`` after ``existing``, separated by a blank line, two in Python (PEP 8)."""
    addition = addition.strip("\n") + "\n"
    if not existing.strip():
        return addition
    separator = "\n\n\n" if suffix == ".py" else "\n\n"
    return existing.rstrip("\n") + separator + addition


def _squash(line: str) -> str:
    """A line with its runs of spaces and tabs made single, and its ends trimmed."""
    return " ".join(line.split())


def _loose_replace(existing: str, old_text: str, new_text: str) -> str | None:
    """``existing`` with ``old_text`` replaced, ignoring differences in spacing.

    A small model copies text with a doubled space, or without the line's
    indentation, so an exact match fails and steps are wasted (Phase 7).
    This matches whole lines only, and only when exactly one block of lines
    matches. If ``old_text`` came without the indentation, ``new_text`` gets
    the file's. Returns None when there is no single match.
    """
    wanted = [_squash(line) for line in old_text.strip("\n").split("\n")]
    if not any(wanted):
        return None
    lines = existing.split("\n")
    squashed = [_squash(line) for line in lines]
    size = len(wanted)
    hits = [i for i in range(len(lines) - size + 1) if squashed[i : i + size] == wanted]
    if len(hits) != 1:
        return None
    start = hits[0]
    replacement = new_text.strip("\n").split("\n") if new_text.strip("\n") else []
    first = lines[start]
    indent = first[: len(first) - len(first.lstrip())]
    if indent and not old_text.lstrip("\n")[:1].isspace():
        replacement = [indent + line if line.strip() else line for line in replacement]
    return "\n".join(lines[:start] + replacement + lines[start + size :])
