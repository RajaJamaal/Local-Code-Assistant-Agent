# The agent protocol

The VS Code extension talks to the agent through one long-lived process, `lca serve --stdio`. The two exchange [JSON-RPC 2.0](https://www.jsonrpc.org/specification) messages, one JSON object per line, UTF-8, on the process's stdin and stdout. The agent writes its logs to stderr. ADR-0005 records why.

Three files describe the protocol, and they must agree:

- [`src/lca/protocol.py`](../src/lca/protocol.py): the definition, as pydantic models.
- [`protocol/examples.json`](../protocol/examples.json): an example of every message. The Python tests (`tests/test_protocol.py`) and the extension's tests (`vscode-extension/test/protocol.test.ts`) both check each example against their own types.
- This page.

Field names are camelCase on the wire. Unknown fields in parameters are rejected with `-32602`, so a misspelt option is an error rather than ignored. The protocol version is `1`. It changes only when a message changes incompatibly.

## Lifecycle

1. The editor starts `python -m lca serve --stdio` in the workspace folder.
2. It sends `initialize` and waits for the result. Every other request before that gets `-32002`.
3. It sends `chat` requests, one at a time. While a chat runs, the server sends notifications that carry the chat's request id as `chatId`.
4. It sends `shutdown`. The server stops any running chat, answers `null` and exits with code 0. If stdin closes first, the server does the same without answering.

```text
editor                                   lca serve --stdio
  | -- initialize {workspace} -------------> |   (loads the model in the background)
  | <------------------ {tools, versions} -- |
  | -- chat {prompt} (id 7) ---------------> |
  | <---------- chat/event {model_step} ---- |
  | <---------- chat/event {tool_call} ----- |
  | <---------- chat/event {tool_result} --- |
  | <---------- chat/text {delta} (many) --- |
  | <---------- chat/event {answer} -------- |
  | <------- result of 7 {success, ...} ---- |
  | -- shutdown ---------------------------> |
  | <----------------------------- null ---- |
```

## Requests (editor to server)

| Method | Parameters | Result |
| --- | --- | --- |
| `initialize` | `workspace` (an existing folder; required), `model` (default `qwen3:4b`), `strategy` (`constrained` or `native`), `temperature` (0 to 2, default 0.1), `allowCommands` (default false), `ollamaUrl`, `warmUp` (default true), `reviewChanges` (default true) | `protocolVersion`, `serverVersion`, `workspace` (resolved), `tools` |
| `chat` | `prompt` (required, not empty), `context`, `mode` (`ask` or `edit`, default `edit`), and optionally `model`, `strategy` and `temperature` to override the `initialize` values for this chat | `success`, `response`, `error`, `errorCode`, `cancelled`, `steps`, `toolErrors`, `filesWritten`, `changes`, `problems`, `usage` (`inputTokens`, `outputTokens`, `totalTokens`), `elapsedSeconds` |
| `cancel` | `id`: the request id of the chat to stop | `cancelled`: false if no chat with that id is running |
| `approval/respond` | `approvalId`, `approved` | `{}` |
| `shutdown` | none | `null` |

Notes:

- **`warmUp`** loads the model and processes the system prompt as soon as `initialize` returns, with the same settings the chats use. Ollama keeps the model loaded for 30 minutes after the last request (`keep_alive`), and caches the system prompt, so a chat then starts without the cold-start cost.
- **`reviewChanges`** keeps the workspace unchanged: each file the agent writes or edits comes back in the result's `changes` as `{path, original, content}`, for the editor to show and apply (ADR-0006). `original` is the content the agent read before its first change, and is absent for a new file. Within a chat the agent reads its own proposed changes back. `filesWritten` is then empty. With `reviewChanges: false` the agent writes the files and lists them in `filesWritten`.
- **`problems`** lists the problems the agent's changes leave in Python code, such as an import of a name the changed file no longer defines (ADR-0014). The response ends with the same list, after "These problems remain in the changed code:", so that a client that shows only the text still tells the user. The list lets an editor show them beside the changes without parsing text. It is empty when there are none, and was added without a version change.
- **`mode`** is what the user lets this chat do (ADR-0024). In `ask` mode the agent only reads and answers: it is offered `list_directory` and `read_file` alone, and the request gate is not asked, which saves a model call. `changes` and `filesWritten` are then always empty. In `edit` mode the gate decides whether the tools that change files are offered, as before. The field was added without a version change; an older server rejects it with `InvalidParams`, so a client sends it only for `ask`.
- **`allowCommands`** adds `run_command` to the tools (ADR-0008). Every command still needs the user's approval through `approval/requested`.
- **A cancelled chat** still answers its `chat` request: `success` false, `cancelled` true and `error` "Stopped by the user.". The model request is aborted, and Ollama stops generating.
- **A failed chat** (the model is unreachable, or the step limit is reached) is a normal result with `success` false and an `error`, not a JSON-RPC error. JSON-RPC errors are for messages the server cannot act on.
- **`errorCode`** says why a chat failed, when the editor can offer a next step for it. It is absent for other failures, so an editor shows the `error` text alone. It was added without a version change, because clients ignore fields they do not know.

  | `errorCode` | Meaning |
  | --- | --- |
  | `ollama_unreachable` | Ollama does not answer at its URL. |
  | `model_missing` | Ollama has no model with that name. |
  | `step_limit` | The step limit was reached without a final answer. |
  | `tool_errors` | Too many actions failed. |
  | `stopped` | The user stopped the chat; `cancelled` is true. |

## Notifications (server to editor)

| Method | Parameters | When |
| --- | --- | --- |
| `chat/text` | `chatId`, `delta` | The next piece of the final answer, as the model writes it. Joined, the deltas are the answer. When the agent's changes leave problems in Python code, the last delta lists them, after "These problems remain in the changed code:" (ADR-0014). |
| `chat/event` | `chatId`, `kind`, `step`, `data` | Progress; see below. |
| `approval/requested` | `chatId`, `approvalId`, `kind` (`command`), `command` (program and arguments), `cwd` | The agent wants to run a command and waits for `approval/respond`. |

Kinds of `chat/event`, and their `data`:

| `kind` | `data` |
| --- | --- |
| `context_cut` | `tokens`, `limit`: the context was cut to fit the budget (ADR-0004) |
| `model_step` | `seconds`, `inputTokens`, `outputTokens`: one model call finished. Step 0 is the request gate, which decides whether the request asks for file changes (ADR-0013). |
| `tool_call` | `name`, `args` |
| `tool_result` | `name`, `ok`, `output` (the first 500 characters) |
| `invalid_reply` | `reason`, `reply`: the model's reply was not a valid action; it is asked again |
| `answer` | `answer` |
| `failure` | `error`; `code`, the chat result's `errorCode`, when there is one; and `cancelled` true when the user stopped the chat |

## Errors

| Code | Meaning |
| --- | --- |
| -32700 | The line is not JSON. The `id` is null. |
| -32600 | Not a JSON-RPC 2.0 request: no `jsonrpc: "2.0"`, no method, or an id that is not a number or a string. |
| -32601 | Unknown method. |
| -32602 | Invalid parameters. The message names each problem, for example `prompt: String should have at least 1 character`. |
| -32603 | An internal error in the server. |
| -32002 | A request other than `initialize` came first. |
| -32001 | `chat` while another chat is running. Cancel it first. |

## Approving commands

When the model calls `run_command`, the server sends `approval/requested` and the chat waits. The editor shows the command and answers with `approval/respond`. Nothing runs until `approved` is true. Cancelling the chat refuses its pending approvals. An `approval/respond` for an approval that is no longer pending gets `-32602`.

## Trying it by hand

```bash
cd "$(mktemp -d)"
{
  echo '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"workspace":".","warmUp":false}}'
  echo '{"jsonrpc":"2.0","id":2,"method":"chat","params":{"prompt":"hello"}}'
  sleep 2   # shutdown, or the end of input, stops a running chat
  echo '{"jsonrpc":"2.0","id":3,"method":"shutdown"}'
} | LCA_MOCK_MODEL=1 uv run --project /path/to/Local-Code-Assistant lca serve --stdio
```

`LCA_MOCK_MODEL=1` replaces the model with an echo, so this needs no Ollama. Add `LCA_MOCK_SCRIPT=replies.json`, a JSON list of replies such as `{"action": "write_file", "file_path": "a.py", "content": "x = 1\n"}` and then `{"action": "final_answer", "answer": "Done."}`, to have the mock play them in order: a chat that proposes a change. Leave it out, and allow a minute instead of two seconds, to use the real model.
