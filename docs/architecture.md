# Architecture

How the Local Code Assistant is built, as of v0.2.0. The decisions behind it are the [ADRs](adr/README.md). The plan it came from is the [roadmap](ROADMAP.md#target-architecture).

```mermaid
flowchart LR
  subgraph EXT["VS Code extension (TypeScript)"]
    UI["Sidebar<br/>webview, nonce CSP,<br/>timeline and history"]
    CTX["Context<br/>@ files, selection"]
    CLIENT["Agent client<br/>one process per window"]
    REVIEW["Change review<br/>diff editor, WorkspaceEdit"]
  end
  subgraph AGENT["Agent: Python package lca"]
    RPC["Server<br/>JSON-RPC 2.0 over stdio"]
    GATE["Request gate<br/>may files change?"]
    LOOP["LangGraph loop<br/>model step, tool step,<br/>guards"]
    STRAT["Constrained JSON<br/>one schema branch per tool"]
    TOOLS["Tools<br/>list, read, write, edit,<br/>run (approved)"]
    DIAG["Python checks<br/>syntax, names, imports"]
    BOX["Sandbox<br/>resolved paths"]
  end
  OLLAMA[("Ollama<br/>qwen3:4b")]
  UI <--> CLIENT
  CTX --> CLIENT
  CLIENT <-->|"one JSON message per line"| RPC
  RPC --> GATE --> LOOP
  LOOP --> STRAT --> OLLAMA
  GATE --> OLLAMA
  LOOP --> TOOLS --> BOX
  TOOLS --> DIAG
  RPC -->|"proposed changes"| REVIEW
```

## One request, end to end

1. **The user asks**, for example "Add a function add(a, b) that returns a + b to math_ops.py". The extension sends a `chat` request with the prompt, the `@` files on its chips and any selection the user added, cut to a token budget ([ADR-0004](adr/0004-token-budget.md)). Open editors are not sent: the agent reads what it needs.
2. **The gate decides** from the request alone whether files may change. A greeting or a question loses the tools that change files for the whole task. The gate never reads files or context, so text planted in a file cannot unlock changes ([ADR-0013](adr/0013-guard-the-agent-in-the-grammar.md)). In Ask mode the user has decided instead: only the tools that read are offered, and the gate is not asked. A tool withdrawn for the task is never run, even if a model names it ([ADR-0024](adr/0024-ask-and-edit-modes.md)).
3. **The loop alternates model steps and tool steps.** Each model step is decoded under a JSON schema with one branch per offered tool, which makes every reply a valid action ([ADR-0002](adr/0002-constrained-json-tool-calling.md)). For example:
   - `list_directory` on `.`
   - `read_file` on `math_ops.py`
   - `edit_file` adding the function at the end.
4. **The change is proposed, not written** ([ADR-0006](adr/0006-review-changes-before-applying.md)). The tool replies "Proposed an addition to the end of 'math_ops.py'. That step is done: the user reviews the change in a diff after you answer." ([ADR-0018](adr/0018-say-a-proposed-change-is-done.md), [ADR-0019](adr/0019-say-the-user-sees-a-diff.md)). Later steps read the proposed content.
5. **The Python checks run** on every changed file and the files that import from it. A problem the task introduced is reported with its line, and while one remains the model cannot give its final answer ([ADR-0014](adr/0014-cache-the-gate-and-hold-the-answer.md), [ADR-0017](adr/0017-measure-review-mode.md)).
6. **The answer streams** into the sidebar as `chat/text` notifications. The `chat` result carries the proposed changes.
7. **The user reviews.** Each change opens in VS Code's diff editor with Apply and Reject. An applied change is a `WorkspaceEdit`, so Ctrl+Z undoes it and unsaved edits are respected.

Stop sends `cancel` and ends the request at once. A command (`run_command`, off unless `allowCommands` is set) waits for an explicit Run in a dialog before it runs ([ADR-0008](adr/0008-run-commands-allowlist-approval.md)).

## The agent (`src/lca/`)

| Module | What it does |
| --- | --- |
| `cli.py` | The `lca` command: `run`, `chat`, `serve`, `doctor` and `eval`. |
| `server.py`, `protocol.py` | `lca serve --stdio`: one long-lived process speaking JSON-RPC 2.0, one message per line, with pydantic message types ([protocol](protocol.md), [ADR-0005](adr/0005-agent-server-json-rpc-stdio.md)). |
| `agent/loop.py` | The LangGraph loop: model step, tool step, a step limit, an error budget and streamed events. Its guards: a repeated action is not run, and its tool is withdrawn until something changes; the final answer is held back while the task's changes leave Python broken. |
| `agent/strategies.py` | How the model calls tools: `constrained` (the default) or `native`. |
| `agent/gate.py` | The request gate. |
| `agent/prompt.py`, `agent/budget.py`, `agent/models.py` | The system prompt, laid out so Ollama can reuse its cache; the token budget; the Ollama chat model and the mock used without a model. |
| `tools/files.py` | `list_directory`, `read_file`, `write_file` and `edit_file`, writing directly or proposing changes. Text with a NUL character is refused ([ADR-0022](adr/0022-refuse-a-nul-character.md)). |
| `tools/diagnostics.py` | The Python checks: syntax errors, undefined names (pyflakes) and broken project imports. |
| `tools/commands.py` | `run_command`: allowlisted programs, no shell, a timeout, after approval. |
| `sandbox.py` | Confines every path to the workspace by its resolved real path, symlinks included. `.git/` and similar folders are off limits ([ADR-0007](adr/0007-resolved-path-sandbox.md)). |
| `doctor.py` | `lca doctor`: the Python in use, Ollama, the model, its capabilities and context window. |
| `evals/` | `lca eval`: the evaluation harness and its report ([ADR-0011](adr/0011-evaluation-harness.md)). |

## The extension (`vscode-extension/src/`)

| File | What it does |
| --- | --- |
| `extension.ts` | Activation, the sidebar view, settings, requests as a timeline, and the command approval dialog. |
| `review.ts` | Proposed changes in the diff editor; Apply through `WorkspaceEdit`; Reject; Undo apply; Next proposed file; conflict checks. |
| `proposals.ts` | Saves each change set, with its answer, in the workspace's storage and restores it after a reload ([ADR-0023](adr/0023-keep-proposals-across-reloads.md)). |
| `ollamaStatus.ts` | The status bar item: is Ollama running, is the model installed, and a model picker ([ADR-0010](adr/0010-extension-reads-ollama-status.md)). |
| `workspaceFiles.ts` | The `@` file index, kept current by a file watcher. |
| `lib/` | Logic without VS Code, covered by `npm test`. It includes the agent client (`agentClient.ts`: one process, request ids, cancel, restart with backoff), the protocol types, the context, the timeline and outcome cards ([ADR-0016](adr/0016-show-a-run-as-a-timeline.md)), the change card and its line counts, the per-workspace history ([ADR-0015](adr/0015-history-per-workspace.md)), Markdown ([ADR-0009](adr/0009-markdown-answers-in-the-sidebar.md)) and fuzzy matching. |
| `../media/` | The sidebar's script and styles. Every node is built with `textContent`, under a nonce Content Security Policy. |

## Quality

- **Tests without a model.** pytest with a fake chat model, and every test in a temporary folder. Contract tests run each message in `protocol/examples.json` against both the Python and the TypeScript types. The extension has unit tests (`node --test`, jsdom) and integration tests inside VS Code 1.85.0 and stable.
- **Checks.** ruff, mypy, ESLint and `tsc --strict`; pip-audit and npm audit; Dependabot. `make check` runs what CI runs.
- **Evaluation with the real model.** `make evals` runs 12 checked tasks 3 times with fixed seeds, in review mode as the extension runs. It records pass rates with 95 % intervals, steps, tokens and time, and checks what each answer says, apart from the pass rate ([report](evals/README.md), [ADR-0020](adr/0020-check-what-the-answer-says.md)).
- **Releases.** A `v*` tag builds the wheel, the sdist and the `.vsix` in CI, and attaches them to a GitHub Release with the CHANGELOG's notes (`.github/workflows/release.yml`).
