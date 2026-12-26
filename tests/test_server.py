"""The agent server (lca/server.py): JSON-RPC over lines, with a fake model."""

from __future__ import annotations

import asyncio
import json
import os
import subprocess
import sys
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
import pytest
from langchain_core.messages import AIMessage

from lca.agent import AgentConfig
from lca.protocol import ChatResult, ErrorCode
from lca.server import Server
from tests.fakes import FakeChatModel, action, final


class Harness:
    """A Server fed lines directly, collecting what it writes."""

    def __init__(self, *replies: AIMessage | Exception, chunk_delay: float = 0.0) -> None:
        self.model = FakeChatModel(responses=list(replies), chunk_delay=chunk_delay)
        self.configs: list[AgentConfig] = []
        self.out: list[dict[str, Any]] = []
        self.server = Server(
            lambda line: self.out.append(json.loads(line)), model_factory=self._model
        )

    def _model(self, config: AgentConfig) -> FakeChatModel:
        self.configs.append(config)
        return self.model

    def send(self, id_: int | None, method: str, params: dict[str, Any] | None = None) -> None:
        message: dict[str, Any] = {"jsonrpc": "2.0", "method": method, "params": params or {}}
        if id_ is not None:
            message["id"] = id_
        self.server.handle_line(json.dumps(message))

    async def reply(self, id_: int, timeout: float = 5.0) -> dict[str, Any]:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            for message in self.out:
                if message.get("id") == id_ and "method" not in message:
                    return message
            await asyncio.sleep(0.01)
        raise AssertionError(f"no reply to {id_}; got {self.out}")

    async def notification(self, method: str, timeout: float = 5.0) -> dict[str, Any]:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            for message in self.out:
                if message.get("method") == method:
                    return message["params"]
            await asyncio.sleep(0.01)
        raise AssertionError(f"no {method}; got {self.out}")

    def notifications(self, method: str) -> list[dict[str, Any]]:
        return [m["params"] for m in self.out if m.get("method") == method]

    async def initialize(self, workspace: Path, **params: Any) -> dict[str, Any]:
        self.send(0, "initialize", {"workspace": str(workspace), "warmUp": False, **params})
        return await self.reply(0)


def run(scenario: Callable[[], Any]) -> Any:
    return asyncio.run(scenario())


def test_initialize_reports_the_tools(workspace: Path):
    async def scenario():
        h = Harness()
        result = (await h.initialize(workspace))["result"]
        assert result["protocolVersion"] == 1
        assert result["workspace"] == str(workspace)
        assert result["tools"] == ["list_directory", "read_file", "write_file", "edit_file"]
        with_commands = Harness()
        tools = (await with_commands.initialize(workspace, allowCommands=True))["result"]["tools"]
        assert tools[-1] == "run_command"

    run(scenario)


@pytest.mark.parametrize(
    ("line", "code"),
    [
        ("not json", ErrorCode.PARSE_ERROR),
        ('{"id": 1, "method": "chat"}', ErrorCode.INVALID_REQUEST),
        ('{"jsonrpc": "2.0", "id": 1}', ErrorCode.INVALID_REQUEST),
        ('{"jsonrpc": "2.0", "id": true, "method": "chat"}', ErrorCode.INVALID_REQUEST),
        ('{"jsonrpc": "2.0", "id": 1, "method": "delete_everything"}', ErrorCode.METHOD_NOT_FOUND),
        (
            '{"jsonrpc": "2.0", "id": 1, "method": "chat", "params": {"prompt": "hi"}}',
            ErrorCode.NOT_INITIALIZED,
        ),
        (
            '{"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {}}',
            ErrorCode.INVALID_PARAMS,
        ),
        (
            '{"jsonrpc": "2.0", "id": 1, "method": "initialize",'
            ' "params": {"workspace": "/no/such/dir"}}',
            ErrorCode.INVALID_PARAMS,
        ),
    ],
)
def test_bad_requests_get_json_rpc_errors(line: str, code: ErrorCode):
    async def scenario():
        h = Harness()
        h.server.handle_line(line)
        for _ in range(100):
            if h.out:
                break
            await asyncio.sleep(0.01)
        assert h.out[0]["error"]["code"] == code

    run(scenario)


def test_unknown_parameters_are_rejected(workspace: Path):
    async def scenario():
        h = Harness()
        await h.initialize(workspace)
        h.send(1, "chat", {"prompt": "hi", "shell": "rm -rf /"})
        error = (await h.reply(1))["error"]
        assert error["code"] == ErrorCode.INVALID_PARAMS
        assert "shell" in error["message"]

    run(scenario)


def test_a_chat_streams_text_and_events_then_returns_its_result(workspace: Path):
    async def scenario():
        h = Harness(
            action("write_file", file_path="a.txt", content="A"), final("Wrote a.txt for you.")
        )
        await h.initialize(workspace)
        h.send(7, "chat", {"prompt": "Write a.txt", "temperature": 0.5})
        result = (await h.reply(7))["result"]
        ChatResult.model_validate(result)
        assert result["success"] is True
        assert result["response"] == "Wrote a.txt for you."
        assert result["filesWritten"] == []
        assert result["changes"] == [{"path": "a.txt", "content": "A"}]
        assert result["problems"] == []
        text = h.notifications("chat/text")
        assert len(text) > 1 and all(t["chatId"] == 7 for t in text)
        assert "".join(t["delta"] for t in text) == "Wrote a.txt for you."
        kinds = [e["kind"] for e in h.notifications("chat/event")]
        # The first model_step is the request gate's (lca.agent.gate), at step 0.
        assert kinds == [
            "model_step",
            "model_step",
            "tool_call",
            "tool_result",
            "model_step",
            "answer",
        ]
        step = h.notifications("chat/event")[0]["data"]
        assert set(step) == {"seconds", "inputTokens", "outputTokens"}
        assert h.configs[-1].temperature == 0.5
        assert not (workspace / "a.txt").exists(), "nothing is written before review"

    run(scenario)


def test_a_failed_chat_says_why_in_its_result_and_its_failure_event(workspace: Path):
    async def scenario():
        refused = httpx.ConnectError("[Errno 111] Connection refused")
        h = Harness(refused, refused)  # the request gate's call, then the agent's
        await h.initialize(workspace)
        h.send(1, "chat", {"prompt": "Write a.txt"})
        result = (await h.reply(1))["result"]
        ChatResult.model_validate(result)
        assert result["success"] is False
        assert result["errorCode"] == "ollama_unreachable"
        failure = h.notifications("chat/event")[-1]
        assert failure["kind"] == "failure"
        assert failure["data"]["code"] == "ollama_unreachable"

    run(scenario)


def test_a_chat_result_lists_the_problems_its_changes_leave(workspace: Path):
    async def scenario():
        h = Harness(action("write_file", file_path="a.py", content="print(nope)\n"), final("Done."))
        await h.initialize(workspace)
        h.send(1, "chat", {"prompt": "Create a.py"})
        result = (await h.reply(1))["result"]
        ChatResult.model_validate(result)
        problem = "a.py line 1: undefined name 'nope'; the line is `print(nope)`"
        assert result["problems"] == [problem]
        assert result["response"].endswith(
            f"These problems remain in the changed code:\n- {problem}"
        )

    run(scenario)


def test_a_chat_in_ask_mode_only_reads(workspace: Path):
    async def scenario():
        h = Harness(action("write_file", file_path="a.py", content="x = 1\n"), final("I read it."))
        await h.initialize(workspace)
        h.send(1, "chat", {"prompt": "Create a.py", "mode": "ask"})
        result = (await h.reply(1))["result"]
        assert h.configs[-1].mode == "ask"
        assert h.model.gate_calls == []
        assert result["success"] and result["changes"] == [] and result["filesWritten"] == []
        assert result["toolErrors"] == 1  # write_file is refused, not run
        assert not (workspace / "a.py").exists()

    run(scenario)


def test_a_chat_without_a_mode_is_in_edit_mode_and_an_unknown_mode_is_rejected(workspace: Path):
    async def scenario():
        h = Harness(final("ok"))
        await h.initialize(workspace)
        h.send(1, "chat", {"prompt": "hi"})
        await h.reply(1)
        assert h.configs[-1].mode == "edit"
        h.send(2, "chat", {"prompt": "hi", "mode": "auto"})
        error = (await h.reply(2))["error"]
        assert error["code"] == ErrorCode.INVALID_PARAMS
        assert "mode" in error["message"]

    run(scenario)


def test_an_editor_can_ask_for_direct_writes(workspace: Path):
    async def scenario():
        h = Harness(action("write_file", file_path="a.txt", content="A"), final("Done."))
        await h.initialize(workspace, reviewChanges=False)
        h.send(1, "chat", {"prompt": "Write a.txt"})
        result = (await h.reply(1))["result"]
        assert result["filesWritten"] == ["a.txt"] and result["changes"] == []
        assert (workspace / "a.txt").read_text() == "A"

    run(scenario)


def test_cancel_stops_a_chat_within_a_second(workspace: Path):
    """Phase 4 acceptance: Stop ends a request within one second."""

    async def scenario():
        h = Harness(final("This answer would take minutes"), chunk_delay=30)
        await h.initialize(workspace)
        h.send(1, "chat", {"prompt": "Slow"})
        await asyncio.sleep(0.2)  # the model call has started and is waiting on its first chunk
        started = time.monotonic()
        h.send(2, "cancel", {"id": 1})
        result = (await h.reply(1))["result"]
        assert time.monotonic() - started < 1.0
        assert result["cancelled"] is True and result["success"] is False
        assert result["errorCode"] == "stopped"
        assert (await h.reply(2))["result"] == {"cancelled": True}
        h.send(3, "cancel", {"id": 1})
        assert (await h.reply(3))["result"] == {"cancelled": False}

    run(scenario)


def test_one_chat_at_a_time(workspace: Path):
    async def scenario():
        h = Harness(final("slow"), chunk_delay=30)
        await h.initialize(workspace)
        h.send(1, "chat", {"prompt": "First"})
        await asyncio.sleep(0.2)  # the first chat is waiting on the model
        h.send(2, "chat", {"prompt": "Second"})
        assert (await h.reply(2))["error"]["code"] == ErrorCode.BUSY
        h.send(3, "cancel", {"id": 1})
        await h.reply(1)

    run(scenario)


@pytest.mark.parametrize("approved", [True, False])
def test_commands_wait_for_the_users_approval(workspace: Path, approved: bool):
    program = Path(sys.executable).name
    if program not in {"python", "python3"}:
        pytest.skip("run_command allows python and python3 only")

    async def scenario():
        h = Harness(
            action("run_command", program=program, arguments=["-c", "print(6 * 7)"]), final("ok")
        )
        await h.initialize(workspace, allowCommands=True)
        h.send(1, "chat", {"prompt": "Run it"})
        request = await h.notification("approval/requested")
        assert request["command"] == [program, "-c", "print(6 * 7)"]
        assert request["chatId"] == 1 and request["cwd"] == str(workspace)
        h.send(2, "approval/respond", {"approvalId": request["approvalId"], "approved": approved})
        assert (await h.reply(2))["result"] == {}
        assert (await h.reply(1))["result"]["success"] is True
        observation = h.model.calls[1][-1].text
        assert ("42" in observation) is approved
        assert ("did not approve" in observation) is not approved

    run(scenario)


def test_cancel_while_waiting_for_approval(workspace: Path):
    async def scenario():
        h = Harness(action("run_command", program="python3", arguments=["-V"]), final("never"))
        await h.initialize(workspace, allowCommands=True)
        h.send(1, "chat", {"prompt": "Run"})
        request = await h.notification("approval/requested")
        started = time.monotonic()
        h.send(2, "cancel", {"id": 1})
        assert (await h.reply(1))["result"]["cancelled"] is True
        assert time.monotonic() - started < 1.0
        h.send(3, "approval/respond", {"approvalId": request["approvalId"], "approved": True})
        assert (await h.reply(3))["error"]["code"] == ErrorCode.INVALID_PARAMS

    run(scenario)


def test_shutdown_stops_the_server(workspace: Path):
    async def scenario():
        h = Harness()
        await h.initialize(workspace)
        h.send(9, "shutdown")
        assert (await h.reply(9))["result"] is None
        assert h.server.stopped.is_set()

    run(scenario)


class ServerProcess:
    """``python -m lca serve --stdio`` as the extension runs it, with the mock model."""

    def __init__(self, workspace: Path, **env: str) -> None:
        self.process = subprocess.Popen(  # noqa: S603
            [sys.executable, "-m", "lca", "serve", "--stdio"],
            cwd=workspace,
            env={**os.environ, "LCA_MOCK_MODEL": "1", **env},
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
        )

    def call(self, id_: int, method: str, params: dict[str, Any]) -> dict[str, Any]:
        """Send a request and return its response, skipping notifications."""
        assert self.process.stdin and self.process.stdout
        message = {"jsonrpc": "2.0", "id": id_, "method": method, "params": params}
        self.process.stdin.write(json.dumps(message) + "\n")
        self.process.stdin.flush()
        while True:
            reply = json.loads(self.process.stdout.readline())
            if reply.get("id") == id_:
                return reply

    def __enter__(self) -> ServerProcess:
        return self

    def __exit__(self, *_: object) -> None:
        self.process.kill()
        self.process.wait()


def test_serve_over_stdio(workspace: Path):
    """The real process, as the extension runs it: one process, several chats."""
    with ServerProcess(workspace) as server:
        server.call(1, "initialize", {"workspace": str(workspace), "warmUp": False})
        assert server.call(2, "chat", {"prompt": "first"})["result"]["response"] == "[mock] first"
        assert server.call(3, "chat", {"prompt": "second"})["result"]["response"] == "[mock] second"
        assert server.call(4, "shutdown", {})["result"] is None
        assert server.process.wait(timeout=10) == 0


def test_a_scripted_mock_proposes_a_change_end_to_end(workspace: Path, tmp_path: Path):
    """LCA_MOCK_SCRIPT: replies that make a change, for tests of the editor's review."""
    script = tmp_path / "script.json"
    script.write_text(
        json.dumps(
            [
                {"action": "write_file", "file_path": "hello.py", "content": "print('hi')\n"},
                {"action": "final_answer", "answer": "Created hello.py."},
            ]
        )
    )
    with ServerProcess(workspace, LCA_MOCK_SCRIPT=str(script)) as server:
        server.call(1, "initialize", {"workspace": str(workspace), "warmUp": False})
        result = server.call(2, "chat", {"prompt": "make hello.py"})["result"]
    assert result["response"] == "Created hello.py."
    assert result["changes"] == [{"path": "hello.py", "content": "print('hi')\n"}]
    assert not (workspace / "hello.py").exists()
