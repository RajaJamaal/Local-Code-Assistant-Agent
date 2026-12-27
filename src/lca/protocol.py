"""Messages between an editor and ``lca serve --stdio`` (ADR-0005).

JSON-RPC 2.0, one JSON object per line on stdin and stdout. The types here
are the definition; ``docs/protocol.md`` describes them, and
``protocol/examples.json`` holds an example of each message, which the
Python and the TypeScript tests both check (contract tests).

Names are camelCase on the wire and snake_case in Python.
"""

from __future__ import annotations

from enum import IntEnum
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel

from lca.agent.loop import FailureCode, Mode
from lca.agent.models import DEFAULT_MODEL
from lca.agent.strategies import StrategyName

#: Raised when a message changes incompatibly.
PROTOCOL_VERSION = 1

RequestId = int | str


class ErrorCode(IntEnum):
    """JSON-RPC error codes; the last two are this protocol's own."""

    PARSE_ERROR = -32700
    INVALID_REQUEST = -32600
    METHOD_NOT_FOUND = -32601
    INVALID_PARAMS = -32602
    INTERNAL_ERROR = -32603
    #: A request other than ``initialize`` came first.
    NOT_INITIALIZED = -32002
    #: ``chat`` while another chat is running: one at a time per server.
    BUSY = -32001


class ProtocolError(Exception):
    """An error to send back as a JSON-RPC error response."""

    def __init__(self, code: ErrorCode, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


class Message(BaseModel):
    """Base for every message body: camelCase aliases, unknown fields rejected."""

    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, extra="forbid")

    def dump(self) -> dict[str, Any]:
        """The body as sent: camelCase, without unset optional fields."""
        return self.model_dump(by_alias=True, exclude_none=True, mode="json")


class Empty(Message):
    """No parameters, or an empty result."""


# Requests from the editor, with their results.


class InitializeParams(Message):
    """``initialize``: the first request, naming the workspace and the defaults."""

    workspace: str
    model: str = DEFAULT_MODEL
    strategy: StrategyName = "constrained"
    temperature: float = Field(default=0.1, ge=0, le=2)
    #: Offer ``run_command``; each command is still approved by the user.
    allow_commands: bool = False
    ollama_url: str | None = None
    #: Load the model and process the system prompt now, so the first chat starts sooner.
    warm_up: bool = True
    #: Return file changes in the result for the user to review, instead of
    #: writing them (ADR-0006). Off only for an editor that writes directly.
    review_changes: bool = True


class InitializeResult(Message):
    protocol_version: int = PROTOCOL_VERSION
    server_version: str
    workspace: str
    tools: list[str]


class ChatParams(Message):
    """``chat``: one task. Unset fields take the ``initialize`` defaults."""

    prompt: str = Field(min_length=1)
    context: str | None = None
    model: str | None = None
    strategy: StrategyName | None = None
    temperature: float | None = Field(default=None, ge=0, le=2)
    #: ``ask`` only reads and answers; ``edit``, the default, may propose changes
    #: (ADR-0024). Added in protocol version 1 without a version change.
    mode: Mode | None = None


class Usage(Message):
    input_tokens: int
    output_tokens: int
    total_tokens: int


class FileChange(Message):
    """A change the agent proposes; nothing is written until the editor applies it."""

    #: Relative to the workspace, with forward slashes.
    path: str
    #: The content the agent read before changing it; absent for a new file.
    original: str | None = None
    content: str


class ChatResult(Message):
    """The outcome of a chat. A stopped chat has ``cancelled`` and no ``response``.

    In review mode ``changes`` lists the proposed changes and ``filesWritten``
    is empty; otherwise the reverse.
    """

    success: bool
    response: str | None = None
    error: str | None = None
    #: Why it failed, when the reason is one an editor can act on; absent otherwise.
    #: Added in protocol version 1 without a version change: clients ignore it if unknown.
    error_code: FailureCode | None = None
    cancelled: bool = False
    steps: int
    tool_errors: int
    files_written: list[str]
    changes: list[FileChange] = Field(default_factory=list)
    #: Problems the changes leave in Python code, also listed at the end of the
    #: response, so that an editor can show them beside the changes without
    #: parsing text. Added in protocol version 1 without a version change.
    problems: list[str] = Field(default_factory=list)
    usage: Usage
    elapsed_seconds: float


class CancelParams(Message):
    """``cancel``: stop the chat whose request had this ``id``."""

    id: RequestId


class CancelResult(Message):
    #: False when no chat with that id is running, for example because it just ended.
    cancelled: bool


class ApprovalRespondParams(Message):
    """``approval/respond``: the user's answer to an ``approval/requested``."""

    approval_id: str
    approved: bool


# Notifications from the server while a chat runs.


class ChatTextParams(Message):
    """``chat/text``: the next piece of the answer's text."""

    chat_id: RequestId
    delta: str


EventKind = Literal[
    "context_cut", "model_step", "tool_call", "tool_result", "invalid_reply", "answer", "failure"
]


class ChatEventParams(Message):
    """``chat/event``: progress, such as a model step or a tool call; see docs/protocol.md."""

    chat_id: RequestId
    kind: EventKind
    step: int
    data: dict[str, Any]


class ApprovalRequestedParams(Message):
    """``approval/requested``: the agent waits until the editor sends ``approval/respond``."""

    chat_id: RequestId
    approval_id: str
    kind: Literal["command"]
    #: The program and its arguments, exactly as they will run, without a shell.
    command: list[str]
    cwd: str


#: Request methods: their parameters and results. ``shutdown`` returns null.
REQUESTS: dict[str, tuple[type[Message], type[Message] | None]] = {
    "initialize": (InitializeParams, InitializeResult),
    "chat": (ChatParams, ChatResult),
    "cancel": (CancelParams, CancelResult),
    "approval/respond": (ApprovalRespondParams, Empty),
    "shutdown": (Empty, None),
}

#: Notification methods, all from the server, and their parameters.
NOTIFICATIONS: dict[str, type[Message]] = {
    "chat/text": ChatTextParams,
    "chat/event": ChatEventParams,
    "approval/requested": ApprovalRequestedParams,
}


def request(id: RequestId, method: str, params: Message) -> dict[str, Any]:
    """A request message."""
    return {"jsonrpc": "2.0", "id": id, "method": method, "params": params.dump()}


def notification(method: str, params: Message) -> dict[str, Any]:
    """A notification message: no id, no response."""
    return {"jsonrpc": "2.0", "method": method, "params": params.dump()}


def response(id: RequestId, result: Message | None) -> dict[str, Any]:
    """A successful response."""
    return {"jsonrpc": "2.0", "id": id, "result": result.dump() if result is not None else None}


def error_response(id: RequestId | None, code: ErrorCode, message: str) -> dict[str, Any]:
    """An error response; ``id`` is null when the request could not be read."""
    return {"jsonrpc": "2.0", "id": id, "error": {"code": int(code), "message": message}}
