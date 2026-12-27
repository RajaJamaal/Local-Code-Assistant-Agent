"""The ``lca`` command (lca/cli.py), as the VS Code extension runs it."""

import io
import json
import os
import tomllib
from pathlib import Path

import pytest

import lca
from lca import cli
from tests.fakes import action, final


def last_json(stdout: str) -> dict:
    """The answer is the last line on stdout."""
    return json.loads(stdout.strip().splitlines()[-1])


def test_help_and_version(run_cli):
    result = run_cli("--help")
    assert result.returncode == 0
    assert "run" in result.stdout and "chat" in result.stdout
    assert run_cli("--version").stdout.startswith("lca ")


def test_the_version_is_the_packages(run_cli):
    # It was written by hand as 0.1.0 and went stale when pyproject.toml moved to 0.2.0.
    project = tomllib.loads((Path(__file__).parents[1] / "pyproject.toml").read_text())
    assert lca.__version__ == project["project"]["version"]
    assert run_cli("--version").stdout.strip() == f"lca {lca.__version__}"


def test_run_prints_one_json_object(run_cli):
    result = run_cli("run", "--json", "Describe the mock.")
    assert result.returncode == 0, result.stderr
    payload = last_json(result.stdout)
    assert payload["success"] is True
    assert payload["response"] == "[mock] Describe the mock."
    assert payload["steps"] == 1
    assert set(payload) == {
        "success",
        "response",
        "steps",
        "tool_errors",
        "files_written",
        "usage",
        "elapsed_seconds",
    }


def test_a_task_that_looks_like_an_option(run_cli):
    payload = last_json(run_cli("run", "--json", "--", "--help").stdout)
    assert payload["response"] == "[mock] --help"


def test_plain_output_and_progress_on_stderr(run_cli):
    result = run_cli("run", "Hello")
    assert result.stdout.strip() == "[mock] Hello"
    assert "[step 1] model replied" in result.stderr


@pytest.mark.finding("PERF-3")
def test_context_is_read_from_stdin(run_cli):
    """The extension sends context over stdin, not as a command-line argument."""
    big = "Open file: a.py\n" + "x" * 200_000
    result = run_cli("run", "--json", "--context-stdin", "--", "Explain a.py", stdin=big)
    assert result.returncode == 0, result.stderr
    assert last_json(result.stdout)["response"].startswith("[mock] Context from the editor:")


@pytest.mark.parametrize(
    "argv",
    [
        ["run"],
        ["run", "--context-stdin", "--context", "x", "q"],
        ["run", "--strategy", "telepathy", "q"],
        ["run", "--mode", "auto", "q"],
        ["chat", "--context-stdin"],
    ],
)
def test_invalid_command_lines(argv):
    with pytest.raises(SystemExit) as exc:
        cli.main(argv)
    assert exc.value.code == 2


def test_the_workspace_option(run_cli, workspace: Path, tmp_path: Path):
    other = tmp_path / "other"
    other.mkdir()
    result = run_cli("run", "--workspace", str(other), "Hi")
    assert result.returncode == 0
    assert run_cli("run", "--workspace", str(tmp_path / "missing"), "Hi").returncode == 2


@pytest.mark.finding("BUG-3")
def test_ollama_unreachable_is_a_clear_failure(run_cli):
    """Acceptance: with Ollama stopped, the CLI fails clearly with success: false."""
    env = {k: v for k, v in os.environ.items() if k != "LCA_MOCK_MODEL"}
    result = run_cli("run", "--json", "--ollama-url", "http://127.0.0.1:9", "Say hi", env=env)
    assert result.returncode == 1
    payload = last_json(result.stdout)
    assert payload["success"] is False
    assert payload["error"].startswith("Cannot reach Ollama at http://127.0.0.1:9.")


def test_failure_without_json_goes_to_stderr(fake_llm, workspace, capsys):
    fake_llm(*[action("read_file", file_path=f"nope{i}") for i in range(4)])
    assert cli.main(["run", "Read nope"]) == 1
    out = capsys.readouterr()
    assert out.out == ""
    assert "Error: Stopped after 4 failed actions" in out.err


def test_run_in_process_with_the_fake_model(fake_llm, workspace: Path, capsys):
    fake_llm(action("write_file", file_path="hello.py", content="print('hi')\n"), final("Done"))
    assert cli.main(["run", "--json", "Create hello.py"]) == 0
    payload = last_json(capsys.readouterr().out)
    assert payload["files_written"] == ["hello.py"]
    assert (workspace / "hello.py").exists()


def test_run_in_ask_mode_changes_nothing(fake_llm, workspace: Path, capsys):
    model = fake_llm(action("write_file", file_path="hello.py", content="x\n"), final("Done"))
    assert cli.main(["run", "--json", "--mode", "ask", "Create hello.py"]) == 0
    payload = last_json(capsys.readouterr().out)
    assert payload["files_written"] == [] and payload["tool_errors"] == 1
    assert not (workspace / "hello.py").exists()
    assert model.gate_calls == []


def test_chat_runs_each_line_as_a_task(run_cli):
    result = run_cli("chat", stdin="first\n\nsecond\nexit\n")
    assert result.returncode == 0
    assert "[mock] first" in result.stdout
    assert "[mock] second" in result.stdout


def test_chat_ends_at_end_of_input(fake_llm, workspace, monkeypatch, capsys):
    fake_llm(final("one"))
    monkeypatch.setattr("sys.stdin", io.StringIO("a task\n"))
    assert cli.main(["chat"]) == 0
    assert "one" in capsys.readouterr().out
