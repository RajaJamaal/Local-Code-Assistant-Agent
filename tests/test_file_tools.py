"""File tools and the path sandbox behind them (src/tools, src/utils/security.py)."""

from pathlib import Path

import pytest

from src.tools.file_tools import execute_command, list_directory, read_file, write_file
from src.utils.security import SecurityValidator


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


def test_list_directory(workspace: Path):
    (workspace / "one.py").touch()
    assert "one.py" in list_directory.invoke({"directory_path": "."})


def test_reading_a_missing_file_is_an_error(workspace: Path):
    assert read_file.invoke({"file_path": "nope.txt"}).startswith("Error:")


@pytest.mark.parametrize(
    "path",
    ["../outside.txt", "/etc/passwd", ".git/config", "node_modules/x.js", "", "a/../../b.txt"],
)
def test_sandbox_rejects(workspace: Path, path: str):
    assert SecurityValidator.validate_file_path(path) is False


def test_writes_outside_the_workspace_are_refused(workspace: Path, tmp_path: Path):
    result = write_file.invoke({"file_path": "../outside.txt", "content": "x"})
    assert result.startswith("Error:")
    assert not (tmp_path / "outside.txt").exists()


@pytest.mark.finding("SEC-2")
@pytest.mark.xfail(reason="SEC-2: containment is a string prefix check; fixed in Phase 2")
def test_sibling_folder_sharing_the_prefix_is_outside(workspace: Path, tmp_path: Path):
    write_file.invoke({"file_path": "../proj-evil/x.txt", "content": "x"})
    assert not (tmp_path / "proj-evil" / "x.txt").exists()


@pytest.mark.finding("SEC-2")
@pytest.mark.xfail(reason="SEC-2: symlinks are not resolved; fixed in Phase 2")
def test_symlink_out_of_the_workspace_is_refused(workspace: Path, tmp_path: Path):
    (tmp_path / "outside").mkdir()
    (workspace / "link").symlink_to(tmp_path / "outside")
    write_file.invoke({"file_path": "link/pwned.txt", "content": "x"})
    assert not (tmp_path / "outside" / "pwned.txt").exists()


@pytest.mark.finding("SEC-1")
@pytest.mark.xfail(reason="SEC-1: the command check is a substring blocklist; fixed in Phase 2")
def test_reordered_rm_flags_are_refused():
    assert SecurityValidator.validate_command("rm -r -f /") is False


@pytest.mark.finding("SEC-1")
@pytest.mark.xfail(reason="SEC-1: commands run through a shell; fixed in Phase 2")
def test_a_command_cannot_write_outside_the_workspace(workspace: Path, tmp_path: Path):
    (tmp_path / "outside").mkdir()
    execute_command.invoke({"command": "echo escaped > ../outside/marker.txt"})
    assert not (tmp_path / "outside" / "marker.txt").exists()
