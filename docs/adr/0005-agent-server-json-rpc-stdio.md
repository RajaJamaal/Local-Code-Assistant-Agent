# ADR-0005: Run one agent process per window, speaking JSON-RPC over stdio

- Status: Accepted
- Date: 2026-12-11
- Phase: 4 (`feat/agent-server`)
- Findings: PERF-2, CORE-3

## Context

Until now the extension started `python -m lca run …` for every request and read the JSON it printed at the end (PERF-2). That has three costs:

- **Start-up.** Importing the agent stack takes over a second, and the agent is rebuilt each time.
- **No feedback.** Output arrives only when the process exits. On the target laptop a request takes 20 to 70 seconds, during which the user sees a spinner.
- **No real Stop.** Killing the process is the only way to stop it. A fixed timeout did that, which is how a slow request ended as "exited with code null".

Commands also need a two-way channel: `run_command` waits for the user's approval (ADR-0008), which a one-shot process with its output on stdout cannot ask for.

## Decision

**One process per VS Code window.** The extension starts `python -m lca serve --stdio` when the first request needs it, and keeps it until the window closes or the settings change. If it exits unexpectedly, the extension restarts it on the next request, waiting 1 s after the first failure and doubling up to 30 s.

**JSON-RPC 2.0, one message per line, over stdin and stdout.** The requests are `initialize`, `chat`, `cancel`, `approval/respond` and `shutdown`. The server sends `chat/text`, `chat/event` and `approval/requested` notifications. Logs go to stderr. [docs/protocol.md](../protocol.md) is the reference.

**One chat at a time per process.** A second `chat` gets a BUSY error. The model is the bottleneck: Ollama on this machine serves one generation at a time, so parallel chats would only slow each other down.

**Streaming.** The agent streams each model reply from Ollama. In the constrained strategy the reply is JSON, so the server decodes the `answer` string as it grows and sends only the answer text, never the JSON around it or a tool call's arguments.

**Cancel.** `cancel` cancels the chat's asyncio task. That closes the HTTP stream to Ollama, which stops generating (measured: the next request ran at normal speed straight after). A tool already running finishes on its thread, and its result is discarded. A pending command approval is refused.

**Keeping the model warm.** Every request sets `keep_alive` to 30 minutes. After `initialize`, the server sends Ollama the system prompt with the chats' context size and a one-token reply, which loads the model and fills the prompt cache (ADR-0004).

**Contract tests.** `protocol/examples.json` holds one example of every message. The Python tests validate each example against the pydantic models in `lca/protocol.py`, and the extension's tests check it against its TypeScript types, so neither side can change a message without the other failing.

## Alternatives considered

- **Language Server Protocol.** It has the right shape (JSON-RPC, a client library in VS Code), but its framing, capability negotiation and document sync are built for language features. Every method here would be a custom one, and `vscode-languageclient` adds a dependency for little gain.
- **HTTP on localhost.** Needs a port, which another program could connect to unless we add authentication. Stdio is private to the two processes and ends with the window.
- **Content-Length framing (as in LSP).** One message per line is simpler to read and debug. JSON never contains a raw newline, so a line is always one whole message.
- **Keep a process per request, and stream its stdout.** Solves feedback but not start-up time, the model being reloaded, or approvals.
- **Several chats per process.** No speed-up with one local model, and more state to get wrong.

## Consequences

- The first request in a window pays the start-up cost once. The warm-up then loads the model while the user types.
- Text appears as the model writes the answer, and Stop ends a request within a second. There is no fixed timeout any more.
- The process holds state (the workspace, the settings), so the extension restarts it when the workspace or a setting changes.
- Protocol changes need both sides and the examples updated together. The contract tests enforce this.
- Other editors could use the same server. Nothing in the protocol is specific to VS Code.
