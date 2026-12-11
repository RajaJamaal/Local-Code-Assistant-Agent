"""File tools (lca/tools/file_tools.py) and the sandbox behind them (lca/sandbox.py)."""

from pathlib import Path

import pytest

from lca.sandbox import Workspace
from lca.tools.file_tools import list_directory, read_file, tools, write_file


def test_write_then_read_inside_the_workspace(workspace: Path):
    assert "Successfully wrote" in write_file.invoke({"file_path": "a.txt", "content": "Hello"})
    assert read_file.invoke({"file_path": "a.txt"}) == "Hello"


def test_write_creates_missing_folders(workspace: Path):
    write_file.invoke({"file_path": "pkg/sub/mod.py", "content": "x = 1\n"})
    assert (workspace / "pkg" / "sub" / "mod.py").read_text() == "x = 1\n"


def test_content_is_written_exactly(workspace: Path):
    content = "def Greet():\n    print('Hello World')\n"
    write_file.invoke({"file_path": "Greet.py", "content": content})
    assert (workspace / "Greet.py").read_text() == content


def test_absolute_paths_inside_the_workspace_are_allowed(workspace: Path):
    write_file.invoke({"file_path": str(workspace / "abs.txt"), "content": "x"})
    assert (workspace / "abs.txt").read_text() == "x"


def test_list_directory_hides_off_limits_folders(workspace: Path):
    (workspace / "one.py").touch()
    (workspace / ".git").mkdir()
    listing = list_directory.invoke({"directory_path": "."})
    assert "one.py" in listing
    assert ".git" not in listing


def test_reading_a_missing_file_is_an_error(workspace: Path):
    assert read_file.invoke({"file_path": "nope.txt"}).startswith("Error:")


def test_commands_are_not_offered_to_the_agent():
    assert [t.name for t in tools] == ["read_file", "write_file", "list_directory"]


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
def test_sandbox_refuses(workspace: Path, path: str):
    result = write_file.invoke({"file_path": path, "content": "x"})
    assert result.startswith("Error:"), result


def test_writes_outside_the_workspace_are_refused(workspace: Path, tmp_path: Path):
    result = write_file.invoke({"file_path": "../outside.txt", "content": "x"})
    assert result.startswith("Error:")
    assert not (tmp_path / "outside.txt").exists()


@pytest.mark.finding("SEC-2")
def test_sibling_folder_sharing_the_prefix_is_outside(workspace: Path, tmp_path: Path):
    result = write_file.invoke({"file_path": "../proj-evil/x.txt", "content": "x"})
    assert "outside the workspace" in result
    assert not (tmp_path / "proj-evil" / "x.txt").exists()


@pytest.mark.finding("SEC-2")
def test_symlink_out_of_the_workspace_is_refused(workspace: Path, tmp_path: Path):
    (tmp_path / "outside").mkdir()
    (workspace / "link").symlink_to(tmp_path / "outside")
    result = write_file.invoke({"file_path": "link/pwned.txt", "content": "x"})
    assert "outside the workspace" in result
    assert not (tmp_path / "outside" / "pwned.txt").exists()


@pytest.mark.finding("SEC-2")
def test_symlinked_file_out_of_the_workspace_cannot_be_read(workspace: Path, tmp_path: Path):
    (tmp_path / "secret.txt").write_text("key")
    (workspace / "innocent.txt").symlink_to(tmp_path / "secret.txt")
    assert "outside the workspace" in read_file.invoke({"file_path": "innocent.txt"})


@pytest.mark.finding("SEC-2")
def test_dangling_symlink_out_of_the_workspace_is_refused(workspace: Path, tmp_path: Path):
    (workspace / "later.txt").symlink_to(tmp_path / "not-yet.txt")
    result = write_file.invoke({"file_path": "later.txt", "content": "x"})
    assert "outside the workspace" in result
    assert not (tmp_path / "not-yet.txt").exists()


def test_symlink_inside_the_workspace_is_allowed(workspace: Path):
    (workspace / "real").mkdir()
    (workspace / "alias").symlink_to(workspace / "real")
    write_file.invoke({"file_path": "alias/f.txt", "content": "x"})
    assert (workspace / "real" / "f.txt").read_text() == "x"


def test_reads_and_writes_are_size_capped(workspace: Path):
    small = Workspace(workspace, max_read_bytes=10, max_write_bytes=10)
    (workspace / "big.txt").write_text("x" * 11)
    with pytest.raises(ValueError, match="limit"):
        small.read_text("big.txt")
    with pytest.raises(ValueError, match="limit"):
        small.write_text("new.txt", "y" * 11)
    assert not (workspace / "new.txt").exists()
