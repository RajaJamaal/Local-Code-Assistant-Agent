"""The command-line interface the VS Code extension runs.

Ports tests/manual/test_cli_simple_suite.py, test_cli_json.py and
test_cli_langgraph_mock.py, run in a temporary workspace instead of the
repository root.
"""

import json
import os
from pathlib import Path

import pytest
from langchain_core.messages import AIMessage


def last_json(stdout: str) -> dict:
    """The CLI may log before answering; the answer is the last line."""
    return json.loads(stdout.strip().splitlines()[-1])


def test_help_runs_without_the_llm_stack(run_cli):
    result = run_cli("--help")
    assert result.returncode == 0
    assert "--backend" in result.stdout


def test_simple_backend_creates_lists_and_reads_a_file(run_cli, workspace: Path):
    result = run_cli("--backend", "simple", "Create a file called notes.txt with content Simple")
    assert result.returncode == 0, result.stderr
    assert "Successfully wrote" in result.stdout
    assert (workspace / "notes.txt").read_text() == "Simple"

    result = run_cli("--backend", "simple", "list directory")
    assert "notes.txt" in result.stdout

    result = run_cli("--backend", "simple", "read file notes.txt")
    assert "Simple" in result.stdout


def test_json_mode_returns_one_json_object(run_cli, workspace: Path):
    result = run_cli(
        "--backend", "simple", "--json", "Create a file called data.txt with content Hello JSON"
    )
    payload = last_json(result.stdout)
    assert payload["success"] is True
    assert (workspace / "data.txt").read_text() == "Hello JSON"

    payload = last_json(run_cli("--backend", "simple", "--json", "read file data.txt").stdout)
    assert payload == {"success": True, "response": "Hello JSON"}


def test_langgraph_backend_can_be_mocked(run_cli):
    env = {**os.environ, "LANGGRAPH_AGENT_MOCK": "1"}
    result = run_cli("--json", "Describe the mock behavior.", env=env)
    payload = last_json(result.stdout)
    assert payload["success"] is True
    assert payload["response"] == "[Mock LangGraph response] Describe the mock behavior."


def test_langgraph_runner_returns_the_model_reply(cli, fake_llm, workspace, capsys):
    fake_llm(AIMessage(content="Hi there"))
    runner = cli.create_runner("langgraph", "phi4-mini:3.8b", 0.1)
    cli.run_and_report(runner, "Say hi", None, True)
    assert last_json(capsys.readouterr().out) == {"success": True, "response": "Hi there"}


@pytest.mark.finding("BUG-3")
@pytest.mark.xfail(reason="BUG-3: agent errors are reported as success; fixed in Phase 3")
def test_model_failure_is_reported_as_failure(cli, fake_llm, workspace, capsys):
    fake_llm(ConnectionError("[Errno 111] Connection refused"))
    runner = cli.create_runner("langgraph", "phi4-mini:3.8b", 0.1)
    cli.run_and_report(runner, "Say hi", None, True)
    assert last_json(capsys.readouterr().out)["success"] is False
