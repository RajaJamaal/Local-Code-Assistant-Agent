"""What the agent does about the mistakes the Phase 6 evaluation found (ADR-0013).

An action that would only repeat itself is not run, and its tool is
withdrawn from the grammar until something changes.
"""

from pathlib import Path
from typing import Any

from langchain_core.messages import AIMessage, HumanMessage

from tests.fakes import FakeChatModel, action, final


def script(*replies: AIMessage) -> FakeChatModel:
    return FakeChatModel(responses=list(replies))


def offered(kwargs: dict[str, Any]) -> list[str]:
    """The actions a constrained call's JSON schema allows."""
    return [branch["properties"]["action"]["const"] for branch in kwargs["format"]["anyOf"]]


# Repeated actions.


def test_a_repeated_read_is_not_run_and_its_tool_is_withdrawn(make_agent, workspace: Path):
    (workspace / "a.py").write_text("x = 1\n")
    model = script(
        action("read_file", file_path="a.py"),
        action("read_file", file_path="a.py"),
        final("x is 1."),
    )
    result = make_agent(model).run("What is x in a.py?")
    assert result.success
    repeat = model.calls[2][-1]
    assert isinstance(repeat, HumanMessage)
    assert "You already took exactly this read_file action" in str(repeat.content)
    assert "x = 1" not in str(repeat.content)
    assert "read_file" in offered(model.call_kwargs[1])
    assert "read_file" not in offered(model.call_kwargs[2])
    assert result.tool_errors == 0


def test_a_change_offers_a_withdrawn_read_again(make_agent, workspace: Path):
    (workspace / "a.py").write_text("x = 1\n")
    model = script(
        action("read_file", file_path="a.py"),
        action("read_file", file_path="a.py"),
        action("edit_file", file_path="a.py", old_text="x = 1", new_text="x = 2"),
        action("read_file", file_path="a.py"),
        final("x is now 2."),
    )
    result = make_agent(model).run("Set x to 2 in a.py")
    assert result.success
    assert "read_file" in offered(model.call_kwargs[3])
    assert "x = 2" in str(model.calls[4][-1].content)  # the read after the change ran


def test_the_same_change_is_never_tried_twice(make_agent, workspace: Path):
    (workspace / "a.py").write_text("x = 1\n")
    edit = {"file_path": "a.py", "old_text": "x = 1", "new_text": "x = 2"}
    model = script(
        action("read_file", file_path="a.py"),
        action("edit_file", **edit),
        action("edit_file", **edit),
        final("Done."),
    )
    result = make_agent(model).run("Set x to 2 in a.py")
    assert result.success
    assert (workspace / "a.py").read_text() == "x = 2\n"
    assert "You already took exactly this edit_file action" in str(model.calls[3][-1].content)
    assert "edit_file" not in offered(model.call_kwargs[3])


def test_reads_with_other_arguments_are_not_repeats(make_agent, workspace: Path):
    (workspace / "a.py").write_text("a\n")
    (workspace / "b.py").write_text("b\n")
    model = script(
        action("read_file", file_path="a.py"),
        action("read_file", file_path="b.py"),
        final("Two files."),
    )
    make_agent(model).run("Read a.py and b.py")
    assert model.calls[2][-1].content == "Result of read_file:\nb\n"
