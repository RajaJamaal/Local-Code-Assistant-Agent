"""The agent loop (lca/agent/loop.py), driven by a scripted fake model."""

import asyncio
import time
from pathlib import Path

import httpx
import ollama
import pytest
from langchain_core.messages import AIMessage, HumanMessage, SystemMessage

from lca.agent import Agent, AgentConfig, AgentEvent, AgentResult
from lca.sandbox import Workspace
from tests.fakes import FakeChatModel, action, final, tool_call


def script(*replies: AIMessage | Exception) -> FakeChatModel:
    return FakeChatModel(responses=list(replies))


def test_tool_call_observation_and_final_answer(make_agent, workspace: Path):
    """The roadmap's core case: the model acts, sees the result, then answers."""
    model = script(
        action("write_file", file_path="hello.py", content="print('hi')\n"),
        final("Created hello.py."),
    )
    result = make_agent(model).run("Create hello.py that prints hi")

    assert result.success, result.error
    assert result.answer == "Created hello.py."
    assert (workspace / "hello.py").read_text() == "print('hi')\n"
    assert result.steps == 2
    assert result.files_written == ["hello.py"]
    # The tool's result reaches the model on the second step, as a plain user turn.
    observation = model.calls[1][-1]
    assert isinstance(observation, HumanMessage)
    assert observation.content == "Result of write_file:\nSuccessfully wrote to 'hello.py'"


def test_read_then_edit(make_agent, workspace: Path):
    (workspace / "math_ops.py").write_text("def sub(a, b):\n    return a - b\n")
    new = "def sub(a, b):\n    return a - b\n\n\ndef add(a, b):\n    return a + b\n"
    model = script(
        action("read_file", file_path="math_ops.py"),
        action("write_file", file_path="math_ops.py", content=new),
        final("Added add(a, b)."),
    )
    result = make_agent(model).run("Add add(a, b) to math_ops.py")
    assert result.success
    assert (workspace / "math_ops.py").read_text() == new
    assert "def sub(a, b)" in model.calls[1][-1].content


def test_an_unread_file_is_not_replaced_and_the_model_recovers(make_agent, workspace: Path):
    (workspace / "math_ops.py").write_text("def sub(a, b):\n    return a - b\n")
    both = "def sub(a, b):\n    return a - b\n\n\ndef add(a, b):\n    return a + b\n"
    model = script(
        action("write_file", file_path="math_ops.py", content="def add(a, b):\n    return a + b\n"),
        action("read_file", file_path="math_ops.py"),
        action("write_file", file_path="math_ops.py", content=both),
        final("Added add."),
    )
    result = make_agent(model).run("Add add(a, b) to math_ops.py")
    assert result.success
    assert result.tool_errors == 1
    assert "Read it with read_file first" in model.calls[1][-1].text
    assert (workspace / "math_ops.py").read_text() == both
    assert result.files_written == ["math_ops.py"]


def test_each_task_starts_without_having_read_anything(make_agent, workspace: Path):
    (workspace / "a.txt").write_text("a")
    model = script(
        action("read_file", file_path="a.txt"),
        final("read"),
        action("write_file", file_path="a.txt", content="b"),
        final("tried"),
    )
    agent = make_agent(model)
    agent.run("Read a.txt")
    result = agent.run("Replace a.txt")
    assert result.tool_errors == 1
    assert (workspace / "a.txt").read_text() == "a"


@pytest.mark.finding("CORE-1")
def test_the_model_is_told_about_its_tools(make_agent):
    """CORE-1: the tools reach the model, in the prompt and in the reply schema."""
    model = script(final("ok"))
    make_agent(model).run("Create hello.py that prints hi")
    system = model.calls[0][0]
    assert isinstance(system, SystemMessage)
    for name in ("list_directory", "read_file", "write_file", "edit_file", "final_answer"):
        assert f"- {name}(" in system.content
    branches = model.call_kwargs[0]["format"]["anyOf"]
    assert {b["properties"]["action"]["const"] for b in branches} >= {"write_file"}


def test_the_system_prompt_is_the_same_for_every_task(make_agent):
    """A stable prefix lets Ollama reuse its prompt cache across requests."""
    model = script(final("a"), final("b"))
    agent = make_agent(model)
    agent.run("First task", context="some file")
    agent.run("Another task")
    assert model.calls[0][0] == model.calls[1][0]


def test_context_comes_before_the_task_in_the_user_turn(make_agent):
    model = script(final("ok"))
    make_agent(model).run("Explain it", context="@a.py:\nx = 1")
    user = model.calls[0][1]
    assert user.content == "Context from the editor:\n@a.py:\nx = 1\n\nTask: Explain it"


def test_native_strategy(make_agent, workspace: Path):
    model = script(
        tool_call("write_file", file_path="a.txt", content="A"),
        AIMessage(content="Wrote a.txt"),
    )
    result = make_agent(model, strategy="native").run("Write a.txt")
    assert result.success
    assert result.answer == "Wrote a.txt"
    assert (workspace / "a.txt").read_text() == "A"
    assert [t.name for t in model.bound_tools][-1] == "edit_file"


def test_the_step_limit_ends_the_task_as_a_failure(make_agent):
    model = script(*[action("list_directory", directory_path=".") for _ in range(3)])
    result = make_agent(model, max_steps=3).run("Loop forever")
    assert not result.success
    assert result.error == "Stopped after 3 steps without a final answer."
    assert result.error_code == "step_limit"
    assert result.events[-1].data["code"] == "step_limit"
    assert len(model.calls) == 3


def test_too_many_failed_actions_end_the_task_as_a_failure(make_agent):
    model = script(*[action("read_file", file_path=f"missing{i}.txt") for i in range(5)])
    result = make_agent(model, max_tool_errors=2).run("Read files")
    assert not result.success
    assert result.tool_errors == 3
    assert "Stopped after 3 failed actions" in (result.error or "")
    assert "missing2.txt" in (result.error or "")
    assert result.error_code == "tool_errors"
    assert len(model.calls) == 3


def test_an_invalid_reply_is_reported_to_the_model_which_recovers(make_agent):
    model = script(
        AIMessage(content='{"action": "write_fi'),
        action("unknown_tool"),
        final("Sorry, done."),
    )
    result = make_agent(model).run("Do it")
    assert result.success
    assert result.tool_errors == 2
    feedback = model.calls[1][-1].text
    assert feedback.startswith("Error: Your reply was not a complete JSON object.")
    assert "Unknown action 'unknown_tool'" in model.calls[2][-1].content


def test_wrong_arguments_are_reported_to_the_model(make_agent):
    model = script(action("write_file", file_path="a.txt"), final("ok"))
    make_agent(model).run("Write")
    assert "wrong arguments for write_file: content: Field required" in model.calls[1][-1].content


def test_sandbox_refusals_are_failed_actions(make_agent, tmp_path: Path):
    model = script(action("write_file", file_path="../escape.txt", content="x"), final("ok"))
    result = make_agent(model).run("Escape")
    assert result.tool_errors == 1
    assert "outside the workspace" in model.calls[1][-1].content
    assert not (tmp_path / "escape.txt").exists()


@pytest.mark.parametrize(
    ("error", "message", "code"),
    [
        (
            httpx.ConnectError("[Errno 111] Connection refused"),
            "Cannot reach Ollama at",
            "ollama_unreachable",
        ),
        (
            ollama.ResponseError("model 'x' not found", status_code=404),
            "Ollama has no model named 'qwen3:4b'. Install it with `ollama pull",
            "model_missing",
        ),
        (httpx.ReadTimeout("slow"), "did not answer in time", None),
        (RuntimeError("boom"), "The model call failed: RuntimeError: boom", None),
    ],
)
def test_model_errors_are_failures_with_a_clear_message(make_agent, error, message, code):
    result = make_agent(script(error)).run("Hi")
    assert not result.success
    assert message in (result.error or "")
    assert result.error_code == code
    failure = result.events[-1]
    assert failure.kind == "failure"
    assert failure.data.get("code") == code, "an unknown failure sends no code"


def test_events_report_progress(make_agent):
    model = script(action("list_directory", directory_path="."), final("Empty."))
    seen: list[AgentEvent] = []
    result = make_agent(model).run("List", on_event=seen.append)
    kinds = [(e.kind, e.step) for e in seen]
    assert kinds == [
        ("model_step", 0),  # the request gate
        ("model_step", 1),
        ("tool_call", 1),
        ("tool_result", 1),
        ("model_step", 2),
        ("answer", 2),
    ]
    assert seen == result.events
    assert seen[2].data == {"name": "list_directory", "args": {"directory_path": "."}}


def test_token_usage_is_summed_over_steps(make_agent):
    usage = {"input_tokens": 100, "output_tokens": 10, "total_tokens": 110}
    model = script(
        AIMessage(
            content='{"action": "list_directory", "directory_path": "."}', usage_metadata=usage
        ),
        AIMessage(content='{"action": "final_answer", "answer": "ok"}', usage_metadata=usage),
    )
    result = make_agent(model).run("List")
    assert (result.input_tokens, result.output_tokens) == (200, 20)
    assert result.to_json()["usage"] == {
        "input_tokens": 200,
        "output_tokens": 20,
        "total_tokens": 220,
    }


def test_ollama_settings(fake_llm, workspace: Path):
    model = fake_llm(final("ok"))
    Agent(Workspace(workspace), AgentConfig(model="m:1b", temperature=0.3, base_url="http://h:1"))
    assert model.init_kwargs == {
        "model": "m:1b",
        "temperature": 0.3,
        "base_url": "http://h:1",
        "num_ctx": 4096,
        "num_predict": 1024,
        "keep_alive": "30m",
        "seed": None,
        "reasoning": False,  # thinking off by default (ADR-0012)
    }


def test_seed_and_thinking_reach_ollama(fake_llm, workspace: Path):
    model = fake_llm(final("ok"))
    Agent(Workspace(workspace), AgentConfig(seed=7, think=True))
    assert model.init_kwargs["seed"] == 7
    assert model.init_kwargs["reasoning"] is True


@pytest.mark.finding("BUG-6")
def test_running_writes_nothing_but_the_requested_files(make_agent, workspace: Path):
    """BUG-6: the old manager left agent.log in the user's workspace."""
    model = script(action("write_file", file_path="a.txt", content="A"), final("ok"))
    make_agent(model).run("Write a.txt")
    assert sorted(p.name for p in workspace.iterdir()) == ["a.txt"]


def test_the_final_answer_is_streamed_as_it_is_written(make_agent):
    model = script(action("list_directory", directory_path="."), final('Two "files": a\nb'))
    pieces: list[str] = []
    result = make_agent(model).run("List", on_text=pieces.append)
    assert len(pieces) > 1, "the answer arrives in pieces"
    assert "".join(pieces) == 'Two "files": a\nb' == result.answer


def test_native_answers_are_streamed(make_agent):
    pieces: list[str] = []
    make_agent(script(AIMessage(content="Plain answer")), strategy="native").run(
        "Hi", on_text=pieces.append
    )
    assert "".join(pieces) == "Plain answer"


def test_cancelling_stops_the_run_within_a_second(make_agent):
    """Phase 4 acceptance: Stop ends a request within one second."""
    model = FakeChatModel(responses=[final("never finished")], chunk_delay=30)
    agent = make_agent(model)

    async def scenario() -> tuple[AgentResult, float]:
        task = asyncio.create_task(agent.arun("Slow"))
        await asyncio.sleep(0.2)
        started = time.monotonic()
        task.cancel()
        result = await task
        return result, time.monotonic() - started

    result, seconds = asyncio.run(scenario())
    assert seconds < 1.0
    assert result.cancelled and not result.success
    assert result.error == "Stopped by the user."
    assert result.error_code == "stopped"
    assert result.to_json()["cancelled"] is True


def test_commands_need_an_approver(make_agent, workspace: Path):
    assert "run_command" not in [t.name for t in make_agent(script()).tools]
    seen: list[list[str]] = []

    def deny(command: list[str]) -> bool:
        seen.append(command)
        return False

    model = script(action("run_command", program="git", arguments=["status"]), final("ok"))
    agent = Agent(Workspace(workspace), AgentConfig(), model=model, approver=deny)
    assert "- run_command(program, arguments)" in agent.system.text
    agent.run("Show git status")
    assert seen == [["git", "status"]]
    assert "did not approve" in model.calls[1][-1].text


def test_warm_up_caches_the_system_prompt_with_the_chats_settings(workspace, monkeypatch):
    """The warm-up must use the chats' num_ctx, or Ollama would reload the model."""
    calls: list[dict] = []

    class FakeClient:
        def __init__(self, host: str) -> None:
            calls.append({"host": host})

        async def chat(self, **kwargs: object) -> None:
            calls.append(kwargs)

    monkeypatch.setattr("lca.agent.models.ollama.AsyncClient", FakeClient)
    monkeypatch.delenv("LCA_MOCK_MODEL", raising=False)
    agent = Agent(Workspace(workspace), AgentConfig(base_url="http://h:1"))
    asyncio.run(agent.warm_up())
    assert calls[0] == {"host": "http://h:1"}
    assert calls[1]["messages"] == [{"role": "system", "content": agent.system.text}]
    assert calls[1]["options"] == {"num_ctx": 4096, "num_predict": 1}
    assert calls[1]["keep_alive"] == "30m"


def test_warm_up_does_nothing_for_other_models(make_agent):
    asyncio.run(make_agent(script()).warm_up())


def test_the_default_model_is_qwen3_with_thinking_off():
    """The model the December 2026 evaluation chose (ADR-0012)."""
    config = AgentConfig()
    assert (config.model, config.think, config.strategy) == ("qwen3:4b", False, "constrained")
