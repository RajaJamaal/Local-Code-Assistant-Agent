"""run_command (src/tools/commands.py): no shell, an allowlist, approval, limits."""

import shutil
import sys
from pathlib import Path

import pytest

from src.sandbox import Workspace
from src.tools.commands import CommandRunner

PYTHON = Path(sys.executable).name


def approve_all(command: list[str]) -> bool:
    return True


@pytest.fixture
def runner(workspace: Path) -> CommandRunner:
    """A runner that approves everything and allows only the test's Python."""
    assert shutil.which(PYTHON), f"{PYTHON} must be on PATH"
    return CommandRunner(
        Workspace(workspace), approve=approve_all, allowed_programs=frozenset({PYTHON})
    )


def test_an_allowed_approved_command_runs_in_the_workspace(runner: CommandRunner, workspace):
    result = runner.run(PYTHON, ["-c", "import os; print(os.getcwd())"])
    assert "succeeded" in result
    assert str(workspace) in result


def test_commands_are_refused_without_approval(workspace: Path):
    runner = CommandRunner(Workspace(workspace), allowed_programs=frozenset({PYTHON}))
    result = runner.run(PYTHON, ["-c", "open('ran.txt', 'w')"])
    assert "did not approve" in result
    assert not (workspace / "ran.txt").exists()


def test_the_approver_sees_the_exact_command(workspace: Path):
    seen: list[list[str]] = []

    def record(command: list[str]) -> bool:
        seen.append(command)
        return False

    runner = CommandRunner(
        Workspace(workspace),
        approve=record,
        allowed_programs=frozenset({PYTHON}),
    )
    runner.run(PYTHON, ["-V"])
    assert seen == [[PYTHON, "-V"]]


@pytest.mark.finding("SEC-1")
@pytest.mark.parametrize("program", ["rm", "sh", "bash", "curl"])
def test_programs_off_the_allowlist_are_refused(runner: CommandRunner, program: str):
    assert "not an allowed program" in runner.run(program, ["-r", "-f", "/"])


@pytest.mark.finding("SEC-1")
@pytest.mark.parametrize("program", ["/bin/sh", "./python3", "..\\python.exe", ""])
def test_paths_are_refused_as_programs(runner: CommandRunner, program: str):
    assert "must be a program name" in runner.run(program)


@pytest.mark.finding("SEC-1")
def test_a_command_cannot_write_outside_the_workspace(runner, workspace: Path, tmp_path: Path):
    """Shell syntax is passed through as plain arguments, never interpreted."""
    (tmp_path / "outside").mkdir()
    result = runner.run(PYTHON, ["-c", "print('hi')", ">", "../outside/marker.txt"])
    assert "succeeded" in result
    assert not (tmp_path / "outside" / "marker.txt").exists()


def test_commands_time_out(workspace: Path):
    runner = CommandRunner(
        Workspace(workspace),
        approve=approve_all,
        allowed_programs=frozenset({PYTHON}),
        timeout_seconds=0.5,
    )
    assert "timed out" in runner.run(PYTHON, ["-c", "import time; time.sleep(5)"])


def test_output_is_capped(workspace: Path):
    runner = CommandRunner(
        Workspace(workspace),
        approve=approve_all,
        allowed_programs=frozenset({PYTHON}),
        max_output_bytes=100,
    )
    result = runner.run(PYTHON, ["-c", "print('x' * 10000)"])
    assert "[output cut at 100 bytes]" in result
    assert len(result) < 300


def test_failures_report_the_exit_code(runner: CommandRunner):
    result = runner.run(PYTHON, ["-c", "import sys; sys.exit('boom')"])
    assert "exit code 1" in result
    assert "boom" in result


def test_the_runner_is_available_as_a_tool(runner: CommandRunner):
    tool = runner.as_tool()
    assert tool.name == "run_command"
    assert "succeeded" in tool.invoke({"program": PYTHON, "arguments": ["-V"]})
