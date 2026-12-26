"""Ask and Edit modes (ADR-0024).

Ask mode offers only the tools that read and does not ask the request gate;
Edit mode is the agent as before, the gate deciding. A tool withdrawn for the
whole task is never run, whichever mode withdrew it.
"""

from pathlib import Path
from typing import Any

from lca.agent import MODES, Agent, AgentConfig, Mode
from lca.sandbox import Workspace
from tests.fakes import FakeChatModel, action, final, tool_call

READING = ["list_directory", "read_file", "final_answer"]


def offered(kwargs: dict[str, Any]) -> list[str]:
    """The actions a constrained call's JSON schema allows."""
    return [branch["properties"]["action"]["const"] for branch in kwargs["format"]["anyOf"]]


def test_the_modes_are_ask_and_edit_and_edit_is_the_default():
    assert MODES == ("ask", "edit")
    assert AgentConfig().mode == "edit"


def test_ask_mode_offers_only_reading_and_does_not_ask_the_gate(make_agent, workspace: Path):
    (workspace / "main.py").write_text("print('hi')\n")
    # The gate would allow changes: Ask mode never asks it.
    model = FakeChatModel(
        responses=[action("read_file", file_path="main.py"), final("It prints hi.")],
        gate_allows_changes=True,
    )
    result = make_agent(model, mode="ask").run("Add a docstring to main.py")
    assert result.success
    assert model.gate_calls == []
    assert [offered(kwargs) for kwargs in model.call_kwargs] == [READING, READING]
    assert result.changes == [] and result.files_written == []


def test_ask_mode_has_no_gate_step(make_agent):
    result = make_agent(FakeChatModel(responses=[final("ok")]), mode="ask").run("hi")
    steps = [event.step for event in result.events if event.kind == "model_step"]
    assert steps == [1]


def test_ask_mode_sends_what_edit_mode_sends_after_the_gate(workspace: Path):
    # The same system prompt and messages, so Ollama's cached prompt serves both modes.
    def first_call(mode: Mode) -> list[object]:
        model = FakeChatModel(responses=[final("ok")], gate_allows_changes=False)
        Agent(Workspace(workspace), AgentConfig(mode=mode), model=model).run("What is in main.py?")
        return [m.content for m in model.calls[0]]

    assert first_call("ask") == first_call("edit")


def allow(command: list[str]) -> bool:
    return True


def test_ask_mode_withdraws_run_command_too(workspace: Path):
    def actions(mode: Mode) -> list[str]:
        model = FakeChatModel(responses=[final("ok")], gate_allows_changes=True)
        agent = Agent(Workspace(workspace), AgentConfig(mode=mode), model=model, approver=allow)
        agent.run("Run the tests")
        return offered(model.call_kwargs[0])

    assert "run_command" in actions("edit")
    assert actions("ask") == READING


def test_a_locked_tool_is_never_run_even_if_the_model_names_it(make_agent, workspace: Path):
    # The mock model, like a native tool call, can name a tool the grammar left out.
    model = FakeChatModel(
        responses=[action("write_file", file_path="new.py", content="x = 1\n"), final("Done.")]
    )
    result = make_agent(model, mode="ask").run("Create new.py")
    assert not (workspace / "new.py").exists()
    assert result.changes == []
    assert result.tool_errors == 1
    [refusal] = [e for e in result.events if e.kind == "tool_result"]
    assert refusal.data["ok"] is False
    assert "write_file is not available for this request" in refusal.data["output"]


def test_a_native_call_to_a_tool_the_gate_withdrew_is_refused(make_agent, workspace: Path):
    model = FakeChatModel(
        responses=[tool_call("write_file", file_path="new.py", content="x = 1\n"), final("Done.")],
        gate_allows_changes=False,
    )
    result = make_agent(model, strategy="native").run("hi")
    assert not (workspace / "new.py").exists()
    assert result.changes == []
    assert result.tool_errors == 1
