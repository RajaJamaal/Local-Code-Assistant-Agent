"""``lca serve --stdio``: one long-lived agent process for an editor window.

Reads JSON-RPC requests from stdin, one per line, and writes responses and
notifications to stdout, one per line; logs go to stderr (ADR-0005,
docs/protocol.md). One chat runs at a time. Requests are handled
concurrently, so ``cancel`` and ``approval/respond`` arrive while a chat
runs: ``cancel`` cancels the chat's task, which closes the connection to
Ollama and stops it generating.
"""

from __future__ import annotations

import asyncio
import json
import logging
import sys
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Any

from langchain_core.language_models import BaseChatModel
from pydantic import ValidationError
from pydantic.alias_generators import to_camel

from lca import __version__
from lca.agent import Agent, AgentConfig, AgentEvent, AgentResult
from lca.agent.loop import STOPPED
from lca.protocol import (
    NOTIFICATIONS,
    REQUESTS,
    ApprovalRequestedParams,
    ApprovalRespondParams,
    CancelParams,
    CancelResult,
    ChatEventParams,
    ChatParams,
    ChatResult,
    ChatTextParams,
    Empty,
    ErrorCode,
    FileChange,
    InitializeParams,
    InitializeResult,
    Message,
    ProtocolError,
    RequestId,
    Usage,
    error_response,
    notification,
    response,
)
from lca.sandbox import SandboxError, Workspace

log = logging.getLogger(__name__)

#: Builds the chat model for a configuration; tests pass a fake.
ModelFactory = Callable[[AgentConfig], BaseChatModel]


def chat_result(result: AgentResult) -> ChatResult:
    """An agent's result as the protocol sends it."""
    return ChatResult(
        success=result.success,
        response=result.answer if result.success else None,
        error=result.error,
        error_code=result.error_code,
        cancelled=result.cancelled,
        steps=result.steps,
        tool_errors=result.tool_errors,
        files_written=result.files_written,
        changes=[
            FileChange(path=c.path, original=c.original, content=c.content) for c in result.changes
        ],
        problems=result.problems,
        usage=Usage(
            input_tokens=result.input_tokens,
            output_tokens=result.output_tokens,
            total_tokens=result.input_tokens + result.output_tokens,
        ),
        elapsed_seconds=round(result.elapsed_seconds, 2),
    )


class Server:
    """The protocol's server side, independent of where lines come from."""

    def __init__(
        self, write_line: Callable[[str], None], *, model_factory: ModelFactory | None = None
    ) -> None:
        self._write_line = write_line
        self._model_factory = model_factory
        self._init: InitializeParams | None = None
        self._workspace: Workspace | None = None
        self._chat: tuple[RequestId, asyncio.Task[AgentResult]] | None = None
        self._approvals: dict[str, tuple[RequestId, asyncio.Future[bool]]] = {}
        self._tasks: set[asyncio.Task[Any]] = set()
        self._background_tasks: set[asyncio.Task[Any]] = set()
        self._loop: asyncio.AbstractEventLoop | None = None
        self.stopped = asyncio.Event()

    # Transport

    async def serve(self, reader: asyncio.StreamReader) -> None:
        """Handle lines from ``reader`` until ``shutdown`` or the end of input."""
        self._loop = asyncio.get_running_loop()
        while not self.stopped.is_set():
            read = asyncio.ensure_future(reader.readline())
            stop = asyncio.ensure_future(self.stopped.wait())
            done, _ = await asyncio.wait({read, stop}, return_when=asyncio.FIRST_COMPLETED)
            stop.cancel()
            if read not in done:
                read.cancel()
                break
            line = read.result()
            if not line:
                break
            self.handle_line(line.decode("utf-8", errors="replace"))
        await self.close()

    def handle_line(self, line: str) -> None:
        """Start handling one incoming line; a request is answered when it completes."""
        self._loop = self._loop or asyncio.get_running_loop()
        if not line.strip():
            return
        try:
            message = json.loads(line)
        except json.JSONDecodeError as exc:
            self._send(error_response(None, ErrorCode.PARSE_ERROR, f"Not JSON: {exc}"))
            return
        task = asyncio.ensure_future(self._handle(message))
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    async def close(self) -> None:
        """Stop any chat and background work, and wait for pending requests."""
        self._cancel_chat()
        for task in self._background_tasks:
            task.cancel()
        pending = self._tasks | self._background_tasks
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)

    def _send(self, message: dict[str, Any]) -> None:
        self._write_line(json.dumps(message, ensure_ascii=False))

    def _notify(self, method: str, params: Message) -> None:
        assert method in NOTIFICATIONS  # noqa: S101 - a programming error, caught in tests
        self._send(notification(method, params))

    # Dispatch

    async def _handle(self, message: Any) -> None:
        if not isinstance(message, dict) or message.get("jsonrpc") != "2.0":
            self._send(
                error_response(None, ErrorCode.INVALID_REQUEST, "Not a JSON-RPC 2.0 message.")
            )
            return
        id_ = message.get("id")
        method = message.get("method")
        if not isinstance(method, str):
            if "result" in message or "error" in message:
                return  # The server sends no requests, so it expects no responses.
            self._send(error_response(id_, ErrorCode.INVALID_REQUEST, "No method."))
            return
        if id_ is None:
            log.warning("ignored a notification from the client: %s", method)
            return
        if not isinstance(id_, int | str) or isinstance(id_, bool):
            self._send(
                error_response(
                    None, ErrorCode.INVALID_REQUEST, "The id must be a number or a string."
                )
            )
            return
        try:
            result = await self._call(id_, method, message.get("params") or {})
        except ProtocolError as exc:
            self._send(error_response(id_, exc.code, exc.message))
        except Exception as exc:
            log.exception("request %s failed", method)
            self._send(
                error_response(id_, ErrorCode.INTERNAL_ERROR, f"{type(exc).__name__}: {exc}")
            )
        else:
            self._send(response(id_, result))

    async def _call(self, id_: RequestId, method: str, raw_params: Any) -> Message | None:
        if method not in REQUESTS:
            raise ProtocolError(ErrorCode.METHOD_NOT_FOUND, f"Unknown method: {method}")
        params_type, _ = REQUESTS[method]
        try:
            params = params_type.model_validate(raw_params)
        except ValidationError as exc:
            problems = "; ".join(
                f"{'.'.join(map(str, e['loc'])) or 'params'}: {e['msg']}" for e in exc.errors()
            )
            raise ProtocolError(ErrorCode.INVALID_PARAMS, problems) from None
        if method == "initialize":
            assert isinstance(params, InitializeParams)  # noqa: S101
            return self._initialize(params)
        if self._init is None or self._workspace is None:
            raise ProtocolError(ErrorCode.NOT_INITIALIZED, "Send initialize first.")
        if method == "chat":
            assert isinstance(params, ChatParams)  # noqa: S101
            return await self._run_chat(id_, params)
        if method == "cancel":
            assert isinstance(params, CancelParams)  # noqa: S101
            return CancelResult(cancelled=self._cancel_chat(params.id))
        if method == "approval/respond":
            assert isinstance(params, ApprovalRespondParams)  # noqa: S101
            self._answer_approval(params)
            return Empty()
        # shutdown
        self._cancel_chat()
        self.stopped.set()
        return None

    # Methods

    def _initialize(self, params: InitializeParams) -> InitializeResult:
        try:
            workspace = Workspace(Path(params.workspace))
        except (OSError, SandboxError) as exc:
            raise ProtocolError(ErrorCode.INVALID_PARAMS, f"workspace: {exc}") from None
        self._init, self._workspace = params, workspace
        agent = self._agent(ChatParams(prompt="-"), chat_id=None)
        if params.warm_up:
            self._background(agent.warm_up(), "warm-up")
        return InitializeResult(
            server_version=__version__,
            workspace=str(workspace.root),
            tools=[tool.name for tool in agent.tools],
        )

    def _agent(self, params: ChatParams, chat_id: RequestId | None) -> Agent:
        assert self._init is not None and self._workspace is not None  # noqa: S101
        init = self._init
        config = AgentConfig(
            model=params.model or init.model,
            strategy=params.strategy or init.strategy,
            temperature=init.temperature if params.temperature is None else params.temperature,
            base_url=init.ollama_url,
            review_changes=init.review_changes,
            mode=params.mode or "edit",
        )
        model = self._model_factory(config) if self._model_factory else None
        approver = self._approver(chat_id) if init.allow_commands else None
        return Agent(self._workspace, config, model=model, approver=approver)

    async def _run_chat(self, id_: RequestId, params: ChatParams) -> ChatResult:
        if self._chat is not None:
            raise ProtocolError(ErrorCode.BUSY, "A chat is already running; cancel it first.")
        agent = self._agent(params, chat_id=id_)

        def on_event(event: AgentEvent) -> None:
            data = {to_camel(key): value for key, value in event.data.items()}
            self._notify(
                "chat/event",
                ChatEventParams(chat_id=id_, kind=event.kind, step=event.step, data=data),
            )

        def on_text(delta: str) -> None:
            self._notify("chat/text", ChatTextParams(chat_id=id_, delta=delta))

        task = asyncio.ensure_future(
            agent.arun(params.prompt, params.context, on_event=on_event, on_text=on_text)
        )
        self._chat = (id_, task)
        try:
            result = await task
        except asyncio.CancelledError:
            if not task.cancelled():
                raise
            # Cancelled before it started: arun never ran to report it.
            result = AgentResult(success=False, cancelled=True, error=STOPPED, error_code="stopped")
        finally:
            self._chat = None
        return chat_result(result)

    def _cancel_chat(self, id_: RequestId | None = None) -> bool:
        if self._chat is None or (id_ is not None and self._chat[0] != id_):
            return False
        chat_id, task = self._chat
        for approval_id, (owner, future) in list(self._approvals.items()):
            if owner == chat_id and not future.done():
                future.set_result(False)
                self._approvals.pop(approval_id, None)
        task.cancel()
        return True

    # Approvals

    def _approver(self, chat_id: RequestId | None) -> Callable[[list[str]], bool]:
        """An approver for run_command; it runs in a tool thread and waits for the user."""

        def approve(command: list[str]) -> bool:
            assert self._loop is not None and chat_id is not None  # noqa: S101
            future = asyncio.run_coroutine_threadsafe(self._ask(chat_id, command), self._loop)
            return future.result()

        return approve

    async def _ask(self, chat_id: RequestId, command: list[str]) -> bool:
        assert self._workspace is not None  # noqa: S101
        approval_id = uuid.uuid4().hex[:12]
        future: asyncio.Future[bool] = asyncio.get_running_loop().create_future()
        self._approvals[approval_id] = (chat_id, future)
        self._notify(
            "approval/requested",
            ApprovalRequestedParams(
                chat_id=chat_id,
                approval_id=approval_id,
                kind="command",
                command=command,
                cwd=str(self._workspace.root),
            ),
        )
        try:
            return await future
        finally:
            self._approvals.pop(approval_id, None)

    def _answer_approval(self, params: ApprovalRespondParams) -> None:
        entry = self._approvals.get(params.approval_id)
        if entry is None:
            raise ProtocolError(
                ErrorCode.INVALID_PARAMS, f"No pending approval {params.approval_id}."
            )
        if not entry[1].done():
            entry[1].set_result(params.approved)

    def _background(self, coroutine: Any, what: str) -> None:
        async def run() -> None:
            try:
                await coroutine
            except Exception as exc:
                log.info("%s failed: %s", what, exc)

        task = asyncio.ensure_future(run())
        self._background_tasks.add(task)
        task.add_done_callback(self._background_tasks.discard)


async def serve_stdio(*, model_factory: ModelFactory | None = None) -> None:
    """Serve over this process's stdin and stdout."""
    loop = asyncio.get_running_loop()
    reader = asyncio.StreamReader(limit=16 * 1024 * 1024)
    await loop.connect_read_pipe(lambda: asyncio.StreamReaderProtocol(reader), sys.stdin)

    def write_line(line: str) -> None:
        sys.stdout.write(line + "\n")
        sys.stdout.flush()

    server = Server(write_line, model_factory=model_factory)
    await server.serve(reader)
