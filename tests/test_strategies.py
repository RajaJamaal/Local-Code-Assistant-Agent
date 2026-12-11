"""Tool-calling strategies (lca/agent/strategies.py): constrained JSON and native."""

import json
from pathlib import Path

import pytest
from langchain_core.messages import AIMessage, HumanMessage, ToolMessage

from lca.agent.strategies import (
    FINAL_ANSWER,
    ConstrainedJson,
    FinalAnswer,
    InvalidReply,
    NativeToolCalls,
    ToolRequest,
    action_schema,
    create_strategy,
)
from lca.sandbox import Workspace
from lca.tools.files import make_file_tools
from tests.fakes import FakeChatModel


@pytest.fixture
def tools(workspace: Path):
    return make_file_tools(Workspace(workspace))


def test_the_schema_has_one_branch_per_tool_and_one_for_the_answer(tools):
    branches = action_schema(tools)["anyOf"]
    actions = [b["properties"]["action"]["const"] for b in branches]
    assert actions == ["list_directory", "read_file", "write_file", "edit_file", FINAL_ANSWER]


def test_every_argument_is_required_and_nothing_else_is_allowed(tools):
    """Optional arguments let phi4-mini end the object early (audit CORE-2)."""
    for branch in action_schema(tools)["anyOf"]:
        assert branch["required"] == list(branch["properties"])
        assert branch["required"][0] == "action"
        assert branch["additionalProperties"] is False


def test_write_file_branch(tools):
    branch = action_schema(tools)["anyOf"][2]
    assert branch["properties"] == {
        "action": {"const": "write_file"},
        "file_path": {"type": "string"},
        "content": {"type": "string"},
    }


def test_constrained_binds_the_schema_as_the_format(tools):
    model = FakeChatModel(responses=[AIMessage(content="{}")])
    strategy = ConstrainedJson(tools)
    strategy.bind(model).invoke("hi")
    assert model.call_kwargs[0]["format"] == strategy.schema


@pytest.mark.parametrize(
    ("reply", "expected"),
    [
        (
            {"action": "read_file", "file_path": "a.py"},
            [ToolRequest("read_file", {"file_path": "a.py"}, "call_3")],
        ),
        ({"action": "final_answer", "answer": "Done."}, FinalAnswer("Done.")),
    ],
)
def test_constrained_parses_actions(tools, reply, expected):
    assert ConstrainedJson(tools).parse(AIMessage(content=json.dumps(reply)), step=3) == expected


@pytest.mark.parametrize(
    ("content", "reason"),
    [
        ('{"action": "read_file", "file_pa', "not a complete JSON object"),
        ('["read_file"]', "must be a JSON object"),
        ('{"action": "rm", "path": "/"}', "Unknown action 'rm'"),
        ('{"action": "final_answer"}', 'needs an "answer"'),
    ],
)
def test_constrained_reports_invalid_replies(tools, content, reason):
    decision = ConstrainedJson(tools).parse(AIMessage(content=content), step=1)
    assert isinstance(decision, InvalidReply)
    assert reason in decision.reason


def test_constrained_history_uses_plain_turns(tools):
    """Ollama's phi4-mini template breaks earlier tool calls (CORE-2), so none are sent."""
    raw = '{"action": "read_file", "file_path": "a.py"}'
    history = [
        HumanMessage(content="task"),
        AIMessage(
            content=raw,
            tool_calls=[{"name": "read_file", "args": {"file_path": "a.py"}, "id": "c1"}],
        ),
        ToolMessage(content="x = 1", name="read_file", tool_call_id="c1"),
    ]
    rendered = ConstrainedJson(tools).render(history)
    assert rendered[1] == AIMessage(content=raw)
    assert isinstance(rendered[1], AIMessage) and not rendered[1].tool_calls
    assert rendered[2] == HumanMessage(content="Result of read_file:\nx = 1")


def test_native_binds_the_tools(tools):
    model = FakeChatModel(responses=[])
    NativeToolCalls(tools).bind(model)
    names = [t.name for t in model.bound_tools]
    assert names == ["list_directory", "read_file", "write_file", "edit_file"]


def test_native_parses_tool_calls_and_plain_answers(tools):
    strategy = NativeToolCalls(tools)
    call = AIMessage(
        content="", tool_calls=[{"name": "read_file", "args": {"file_path": "a"}, "id": "x"}]
    )
    assert strategy.parse(call, step=1) == [ToolRequest("read_file", {"file_path": "a"}, "x")]
    assert strategy.parse(AIMessage(content="All done"), step=2) == FinalAnswer("All done")


def test_native_reports_invalid_tool_calls(tools):
    reply = AIMessage(
        content="",
        invalid_tool_calls=[
            {
                "name": "read_file",
                "args": "{oops",
                "id": "x",
                "error": "bad JSON",
                "type": "invalid_tool_call",
            }
        ],
    )
    decision = NativeToolCalls(tools).parse(reply, step=1)
    assert isinstance(decision, InvalidReply)
    assert "bad JSON" in decision.reason


def test_unknown_strategy(tools):
    with pytest.raises(ValueError, match="Unknown tool-calling strategy"):
        create_strategy("telepathy", tools)  # type: ignore[arg-type]
