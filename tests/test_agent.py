"""The LangGraph agent loop (src/agent/graph.py) and AgentManager, with a fake model."""

import logging
from pathlib import Path

import pytest
from langchain_core.messages import AIMessage, SystemMessage

from src.agent.graph import CodeAssistantAgent
from tests.fakes import tool_call


def test_final_answer_ends_the_loop(fake_llm, workspace):
    model = fake_llm(AIMessage(content="Done"))
    assert CodeAssistantAgent().invoke("Hello") == "Done"
    assert len(model.calls) == 1


def test_tool_calls_from_the_model_are_executed(fake_llm, workspace: Path):
    model = fake_llm(
        tool_call("write_file", file_path="hello.py", content="print('hi')\n"),
        AIMessage(content="Created hello.py"),
    )
    assert CodeAssistantAgent().invoke("Create hello.py") == "Created hello.py"
    assert (workspace / "hello.py").read_text() == "print('hi')\n"
    # The tool result goes back to the model on the second step.
    assert "Successfully wrote" in model.calls[1][-1].content


def test_context_is_sent_as_a_system_message(fake_llm, workspace):
    model = fake_llm(AIMessage(content="ok"))
    CodeAssistantAgent().invoke("Hello", context="You are in src/app")
    first = model.calls[0][0]
    assert isinstance(first, SystemMessage)
    assert first.content == "You are in src/app"


def test_the_loop_stops_after_repeated_tool_errors(fake_llm, workspace):
    """After four tool errors, the model's next tool request is not executed."""
    failing = [tool_call("read_file", call_id=f"c{i}", file_path="missing.txt") for i in range(6)]
    model = fake_llm(*failing)
    CodeAssistantAgent().invoke("Read missing.txt")
    assert len(model.calls) == 5


def test_an_unknown_tool_is_reported_to_the_model(fake_llm, workspace):
    model = fake_llm(tool_call("delete_everything"), AIMessage(content="ok"))
    CodeAssistantAgent().invoke("Hi")
    assert "not found" in model.calls[1][-1].content


@pytest.mark.finding("CORE-1")
@pytest.mark.xfail(reason="CORE-1: the model is never told about the tools; fixed in Phase 3")
def test_the_model_is_told_about_its_tools(fake_llm, workspace):
    """Whatever the strategy (bind_tools, a JSON schema, or a prompt), the tool
    names must reach the model in something the agent sends it."""
    model = fake_llm(AIMessage(content="ok"))
    CodeAssistantAgent().invoke("Create hello.py that prints hi")
    sent = repr(model.init_kwargs) + repr(model.bound_tools) + repr(model.calls)
    assert "write_file" in sent


def test_manager_imports_and_reuses_its_agent(fake_llm, workspace):
    """BUG-2 regression: the LangGraph path imports psutil, which must be declared."""
    from src.agent.manager import AgentManager

    fake_llm(AIMessage(content="one"), AIMessage(content="two"))
    manager = AgentManager()
    assert manager.process_query("a") == "one"
    agent = manager.agent
    assert manager.process_query("b") == "two"
    assert manager.agent is agent


@pytest.mark.finding("BUG-6")
@pytest.mark.xfail(reason="BUG-6: agent.log is written into the workspace; fixed in Phase 3")
def test_manager_does_not_write_a_log_file_into_the_workspace(workspace: Path):
    from src.agent.manager import AgentManager

    logging.getLogger().handlers.clear()  # basicConfig only acts on a bare root logger
    AgentManager()
    assert not (workspace / "agent.log").exists()
