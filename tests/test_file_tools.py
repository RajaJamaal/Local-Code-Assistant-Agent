"""File tools (lca/tools/files.py) and the sandbox behind them (lca/sandbox.py)."""

from pathlib import Path

import pytest
from langchain_core.tools import BaseTool

from lca.sandbox import Workspace
from lca.tools.files import Change, FileToolState, make_file_tools


@pytest.fixture
def tools(workspace: Path) -> dict[str, BaseTool]:
    """The file tools on the workspace, by name."""
    return {tool.name: tool for tool in make_file_tools(Workspace(workspace))}


def test_write_then_read_inside_the_workspace(tools, workspace: Path):
    assert "Successfully wrote" in tools["write_file"].invoke(
        {"file_path": "a.txt", "content": "Hello"}
    )
    assert tools["read_file"].invoke({"file_path": "a.txt"}) == "Hello"


def test_write_creates_missing_folders(tools, workspace: Path):
    tools["write_file"].invoke({"file_path": "pkg/sub/mod.py", "content": "x = 1\n"})
    assert (workspace / "pkg" / "sub" / "mod.py").read_text() == "x = 1\n"


def test_content_is_written_exactly(tools, workspace: Path):
    content = "def Greet():\n    print('Hello World')\n"
    tools["write_file"].invoke({"file_path": "Greet.py", "content": content})
    assert (workspace / "Greet.py").read_text() == content


def test_absolute_paths_inside_the_workspace_are_allowed(tools, workspace: Path):
    tools["write_file"].invoke({"file_path": str(workspace / "abs.txt"), "content": "x"})
    assert (workspace / "abs.txt").read_text() == "x"


def test_list_directory_hides_off_limits_folders(tools, workspace: Path):
    (workspace / "one.py").touch()
    (workspace / ".git").mkdir()
    listing = tools["list_directory"].invoke({"directory_path": "."})
    assert "one.py" in listing
    assert ".git" not in listing


def test_reading_a_missing_file_is_an_error(tools, workspace: Path):
    assert tools["read_file"].invoke({"file_path": "nope.txt"}).startswith("Error:")


def test_commands_are_not_offered_to_the_agent(tools):
    assert sorted(tools) == ["edit_file", "list_directory", "read_file", "write_file"]


@pytest.mark.parametrize(
    "path",
    [
        "../outside.txt",
        "/etc/passwd",
        "a/../../b.txt",
        ".git/config",
        ".git/hooks/pre-commit",
        ".vscode/tasks.json",
        "node_modules/x.js",
        ".venv/bin/python",
        "",
    ],
)
def test_sandbox_refuses(tools, workspace: Path, path: str):
    result = tools["write_file"].invoke({"file_path": path, "content": "x"})
    assert result.startswith("Error:"), result


def test_writes_outside_the_workspace_are_refused(tools, workspace: Path, tmp_path: Path):
    result = tools["write_file"].invoke({"file_path": "../outside.txt", "content": "x"})
    assert result.startswith("Error:")
    assert not (tmp_path / "outside.txt").exists()


@pytest.mark.finding("SEC-2")
def test_sibling_folder_sharing_the_prefix_is_outside(tools, workspace: Path, tmp_path: Path):
    result = tools["write_file"].invoke({"file_path": "../proj-evil/x.txt", "content": "x"})
    assert "outside the workspace" in result
    assert not (tmp_path / "proj-evil" / "x.txt").exists()


@pytest.mark.finding("SEC-2")
def test_symlink_out_of_the_workspace_is_refused(tools, workspace: Path, tmp_path: Path):
    (tmp_path / "outside").mkdir()
    (workspace / "link").symlink_to(tmp_path / "outside")
    result = tools["write_file"].invoke({"file_path": "link/pwned.txt", "content": "x"})
    assert "outside the workspace" in result
    assert not (tmp_path / "outside" / "pwned.txt").exists()


@pytest.mark.finding("SEC-2")
def test_symlinked_file_out_of_the_workspace_cannot_be_read(tools, workspace: Path, tmp_path: Path):
    (tmp_path / "secret.txt").write_text("key")
    (workspace / "innocent.txt").symlink_to(tmp_path / "secret.txt")
    assert "outside the workspace" in tools["read_file"].invoke({"file_path": "innocent.txt"})


@pytest.mark.finding("SEC-2")
def test_dangling_symlink_out_of_the_workspace_is_refused(tools, workspace: Path, tmp_path: Path):
    (workspace / "later.txt").symlink_to(tmp_path / "not-yet.txt")
    result = tools["write_file"].invoke({"file_path": "later.txt", "content": "x"})
    assert "outside the workspace" in result
    assert not (tmp_path / "not-yet.txt").exists()


def test_symlink_inside_the_workspace_is_allowed(tools, workspace: Path):
    (workspace / "real").mkdir()
    (workspace / "alias").symlink_to(workspace / "real")
    tools["write_file"].invoke({"file_path": "alias/f.txt", "content": "x"})
    assert (workspace / "real" / "f.txt").read_text() == "x"


def test_reads_and_writes_are_size_capped(workspace: Path):
    small = Workspace(workspace, max_read_bytes=10, max_write_bytes=10)
    (workspace / "big.txt").write_text("x" * 11)
    with pytest.raises(ValueError, match="limit"):
        small.read_text("big.txt")
    with pytest.raises(ValueError, match="limit"):
        small.write_text("new.txt", "y" * 11)
    assert not (workspace / "new.txt").exists()


def test_tools_stay_in_their_workspace_when_the_current_folder_changes(
    tools, workspace: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    monkeypatch.chdir(tmp_path)
    tools["write_file"].invoke({"file_path": "a.txt", "content": "x"})
    assert (workspace / "a.txt").exists()
    assert not (tmp_path / "a.txt").exists()


def test_an_existing_file_is_not_replaced_before_it_is_read(tools, workspace: Path):
    """phi4-mini once "added" a function by writing only that function."""
    (workspace / "math_ops.py").write_text("def subtract(a, b): ...\n")
    result = tools["write_file"].invoke(
        {"file_path": "math_ops.py", "content": "def add(a, b): ..."}
    )
    assert result.startswith("Error: 'math_ops.py' already exists. Read it with read_file first")
    assert (workspace / "math_ops.py").read_text() == "def subtract(a, b): ...\n"

    tools["read_file"].invoke({"file_path": "math_ops.py"})
    result = tools["write_file"].invoke({"file_path": "./math_ops.py", "content": "both"})
    assert result.startswith("Successfully wrote")
    assert (workspace / "math_ops.py").read_text() == "both"


def test_a_file_the_agent_wrote_can_be_written_again(tools, workspace: Path):
    tools["write_file"].invoke({"file_path": "new.py", "content": "1"})
    assert (
        tools["write_file"]
        .invoke({"file_path": "new.py", "content": "2"})
        .startswith("Successfully")
    )


def test_resetting_the_state_forgets_what_was_read(workspace: Path):
    state = FileToolState()
    tools = {t.name: t for t in make_file_tools(Workspace(workspace), state)}
    (workspace / "a.txt").write_text("a")
    tools["read_file"].invoke({"file_path": "a.txt"})
    state.reset()
    assert tools["write_file"].invoke({"file_path": "a.txt", "content": "b"}).startswith("Error")


def edit(tools, path: str, old: str, new: str) -> str:
    return tools["edit_file"].invoke({"file_path": path, "old_text": old, "new_text": new})


def test_edit_replaces_one_exact_piece_of_text(tools, workspace: Path):
    (workspace / "m.py").write_text("def f():\n    return 1\n")
    assert edit(tools, "m.py", "return 1", "return 2") == "Successfully edited 'm.py'"
    assert (workspace / "m.py").read_text() == "def f():\n    return 2\n"


@pytest.mark.parametrize(
    ("old", "error"),
    [("return 3", "was not found in 'm.py'"), ("x", "appears 2 times in 'm.py'")],
)
def test_edit_needs_text_that_appears_once(tools, workspace: Path, old: str, error: str):
    (workspace / "m.py").write_text("x = 1\nx = 2\n")
    assert error in edit(tools, "m.py", old, "y")
    assert (workspace / "m.py").read_text() == "x = 1\nx = 2\n"


def test_edit_with_empty_old_text_adds_at_the_end(tools, workspace: Path):
    """What phi4-mini does when asked to add a function to a file."""
    (workspace / "m.py").write_text('"""Doc."""\n\n\ndef sub(a, b):\n    return a - b\n')
    result = edit(tools, "m.py", "", "def add(a, b):\n    return a + b")
    assert result == "Successfully added to the end of 'm.py'"
    assert (workspace / "m.py").read_text() == (
        '"""Doc."""\n\n\ndef sub(a, b):\n    return a - b\n\n\ndef add(a, b):\n    return a + b\n'
    )
    (workspace / "notes.md").write_text("# Notes")
    edit(tools, "notes.md", "", "- one")
    assert (workspace / "notes.md").read_text() == "# Notes\n\n- one\n"


def test_edit_does_not_create_a_file_from_a_mistyped_path(tools, workspace: Path):
    """qwen3:4b, in review mode, added to 'math' after adding to 'math_ops.py'."""
    (workspace / "math_ops.py").write_text("def sub(a, b):\n    return a - b\n")
    result = edit(tools, "math", "", "def add(a, b):\n    return a + b")
    assert result == (
        "Error: File 'math' not found. edit_file changes an existing file; "
        "to create a file, use write_file."
    )
    assert sorted(p.name for p in workspace.iterdir()) == ["math_ops.py"]


@pytest.mark.parametrize("review", [False, True])
def test_text_with_a_nul_character_is_refused(workspace: Path, review: bool):
    """qwen3:4b, moving ``slugify`` into a new file, wrote ``[^a-z0-9]+`` as
    ``[^\\u0000-\\u0100a-z0-9]+``. JSON decodes ``\\u0000`` to a NUL character,
    which Python cannot parse, and the model kept copying it (ADR-0022)."""
    (workspace / "app.py").write_text("x = 1\n")
    state = FileToolState(review=review)
    tools = {t.name: t for t in make_file_tools(Workspace(workspace), state)}
    tools["read_file"].invoke({"file_path": "app.py"})
    replies = [
        tools["write_file"].invoke({"file_path": "text_utils.py", "content": "a = '\x00'\n"}),
        tools["write_file"].invoke({"file_path": "app.py", "content": "x = '\x00'\n"}),
        edit(tools, "app.py", "x = 1", "x = '\x00'"),
        edit(tools, "app.py", "", "y = '\x00'"),
    ]
    refusal = (
        "Error: '{}' was not changed: the text has a NUL character (\\u0000), which a text "
        "file cannot contain. Write it again without one, copying any code exactly as "
        "read_file showed it."
    )
    assert replies == [refusal.format("text_utils.py")] + [refusal.format("app.py")] * 3
    assert (workspace / "app.py").read_text() == "x = 1\n"
    assert not (workspace / "text_utils.py").exists()
    assert state.changes == []
    assert state.written == []


def test_edit_stays_in_the_workspace(tools, tmp_path: Path):
    assert edit(tools, "../x.py", "", "x").startswith("Error:")
    assert not (tmp_path / "x.py").exists()
    assert edit(tools, "missing.py", "a", "b") == "Error: File 'missing.py' not found."


def test_written_files_are_recorded_once_relative_to_the_workspace(workspace: Path):
    state = FileToolState()
    tools = {t.name: t for t in make_file_tools(Workspace(workspace), state)}
    tools["write_file"].invoke({"file_path": str(workspace / "a.py"), "content": "x = 1\n"})
    edit(tools, "a.py", "1", "2")
    tools["write_file"].invoke({"file_path": "pkg/b.py", "content": "y = 1\n"})
    assert state.written == ["a.py", "pkg/b.py"]


# Review mode (ADR-0006): writes become proposed changes; nothing touches the disk.


def _review_tools(workspace: Path) -> tuple[dict[str, BaseTool], FileToolState]:
    state = FileToolState(review=True)
    tools = {t.name: t for t in make_file_tools(Workspace(workspace), state)}
    return tools, state


def test_review_mode_proposes_instead_of_writing(workspace: Path):
    (workspace / "a.py").write_text("x = 1\n")
    tools, state = _review_tools(workspace)
    tools["read_file"].invoke({"file_path": "a.py"})
    tools["edit_file"].invoke({"file_path": "a.py", "old_text": "x = 1", "new_text": "x = 2"})
    tools["write_file"].invoke({"file_path": "pkg/new.py", "content": "y = 3\n"})
    assert (workspace / "a.py").read_text() == "x = 1\n"
    assert not (workspace / "pkg").exists()
    assert state.changes == [
        Change("a.py", "x = 1\n", "x = 2\n"),
        Change("pkg/new.py", None, "y = 3\n"),
    ]
    assert state.written == ["a.py", "pkg/new.py"]


def test_review_mode_tells_the_model_nothing_is_written_yet(workspace: Path):
    # In review mode "Successfully wrote" made phi4-mini tell the user a file
    # "has been updated successfully" while it waited for Apply.
    (workspace / "a.py").write_text("x = 1\n")
    tools, _ = _review_tools(workspace)
    tools["read_file"].invoke({"file_path": "a.py"})
    results = [
        tools["edit_file"].invoke({"file_path": "a.py", "old_text": "x = 1", "new_text": "x = 2"}),
        tools["edit_file"].invoke({"file_path": "a.py", "old_text": "", "new_text": "y = 3"}),
        tools["write_file"].invoke({"file_path": "new.py", "content": "z = 4\n"}),
    ]
    done = " That step is done: the user reviews the change in a diff after you answer."
    assert results == [
        "Proposed an edit to 'a.py'." + done,
        "Proposed an addition to the end of 'a.py'." + done,
        "Proposed new content for 'new.py'." + done,
    ]
    assert not any("Successfully" in r for r in results)
    # Told that the user reviews "before anything is written", qwen3:4b took
    # the change as not yet made and proposed it again (ADR-0018).
    assert not any("before anything is written" in r for r in results)
    # Not told of the diff, qwen3:4b copied the file into its answer (ADR-0019).
    assert all("in a diff" in r for r in results)


def test_later_steps_see_the_proposed_content(workspace: Path):
    tools, state = _review_tools(workspace)
    tools["write_file"].invoke({"file_path": "pkg/new.py", "content": "def f():\n    pass\n"})
    assert tools["read_file"].invoke({"file_path": "pkg/new.py"}) == "def f():\n    pass\n"
    assert "new.py" in tools["list_directory"].invoke({"directory_path": "pkg"})
    assert "pkg" in tools["list_directory"].invoke({"directory_path": "."})
    tools["edit_file"].invoke(
        {"file_path": "pkg/new.py", "old_text": "", "new_text": "def g():\n    pass"}
    )
    (change,) = state.changes
    assert change.original is None, "still a new file after a second change"
    assert change.content.endswith("def g():\n    pass\n")


def test_a_change_undone_by_the_agent_is_not_proposed(workspace: Path):
    (workspace / "a.txt").write_text("same\n")
    tools, state = _review_tools(workspace)
    tools["read_file"].invoke({"file_path": "a.txt"})
    tools["write_file"].invoke({"file_path": "a.txt", "content": "other\n"})
    tools["write_file"].invoke({"file_path": "a.txt", "content": "same\n"})
    assert state.changes == []


def test_review_mode_keeps_the_rules(workspace: Path):
    (workspace / "a.txt").write_text("keep\n")
    tools, state = _review_tools(workspace)
    refused = tools["write_file"].invoke({"file_path": "a.txt", "content": "lost"})
    assert refused.startswith("Error:") and "Read it" in refused
    outside = tools["write_file"].invoke({"file_path": "../x.txt", "content": "x"})
    assert outside.startswith("Error:")
    huge = tools["write_file"].invoke({"file_path": "big.txt", "content": "x" * 300_000})
    assert huge.startswith("Error:") and "limit" in huge
    assert state.changes == []


# edit_file tolerates spacing differences, once and unambiguously (Phase 7).


def _edit(tools: dict[str, BaseTool], old: str, new: str) -> str:
    return tools["edit_file"].invoke({"file_path": "stats.py", "old_text": old, "new_text": new})


def test_an_edit_matches_apart_from_spacing_and_keeps_the_indentation(tools, workspace: Path):
    """qwen3:4b copied a line with a doubled space and without its indentation."""
    (workspace / "stats.py").write_text("def average(v):\n    return sum(v) / (len(v) - 1)\n")
    reply = _edit(tools, "return sum(v) / (len(v) -  1)", "return sum(v) / len(v)")
    assert reply == "Successfully edited 'stats.py' (old_text matched apart from spacing)"
    assert (workspace / "stats.py").read_text() == "def average(v):\n    return sum(v) / len(v)\n"


def test_a_loose_match_must_be_whole_lines_and_unique(tools, workspace: Path):
    (workspace / "stats.py").write_text("a = 1\na = 1\nb = (2 -  1)\n")
    assert _edit(tools, "a  = 1", "a = 2").startswith("Error: old_text was not found")
    assert _edit(tools, "(2 - 1)", "1").startswith("Error: old_text was not found")
    assert (workspace / "stats.py").read_text() == "a = 1\na = 1\nb = (2 -  1)\n"


def test_an_indented_old_text_keeps_the_new_text_as_written(tools, workspace: Path):
    (workspace / "stats.py").write_text("if x:\n    y  = 1\n")
    _edit(tools, "    y = 1", "    y = 2\n    z = 3")
    assert (workspace / "stats.py").read_text() == "if x:\n    y = 2\n    z = 3\n"
