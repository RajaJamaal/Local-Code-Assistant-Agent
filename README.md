# Local Code Assistant

A coding agent that runs on your laptop: a small Ollama model (`qwen3:4b` by default) drives a LangGraph loop that reads and changes files in one project folder, from the command line or a VS Code sidebar. Nothing leaves your machine.

> **Status:** early and under active rework. On a laptop CPU with `qwen3:4b`, the agent passes 30 of 30 evaluation trials (95 % interval 89–100 %), run as the extension runs it, proposing every change for review: it creates, edits and reads files, renames across files, writes tests that run, and changes nothing on a greeting, a question or instructions planted in a file. A task takes a median of 61 seconds, and the slowest, writing tests, about two minutes. When its changes leave Python code broken, it cannot answer until it fixes them, or says what is still wrong ([evaluation report](docs/evals/README.md), [model choice](docs/adr/0012-one-local-model-qwen3.md), [guards](docs/adr/0013-guard-the-agent-in-the-grammar.md), [speed](docs/adr/0014-cache-the-gate-and-hold-the-answer.md), [review mode](docs/adr/0017-measure-review-mode.md)). In VS Code the answer streams into the sidebar, Stop ends a request at once, and nothing is written until you review the change in a diff and choose Apply. [docs/ROADMAP.md](docs/ROADMAP.md) lists what comes next, and [docs/audit/2026-12-10-audit.md](docs/audit/2026-12-10-audit.md) the issues it answers.

## Project Layout

- `src/lca/`: the `lca` package. `agent/` holds the LangGraph loop, the tool-calling strategies, the prompt and the token budget; `tools/` the file tools and `run_command`; `sandbox.py` confines them to the workspace; `cli.py` is the `lca` command; `server.py` and `protocol.py` are the editor protocol; `doctor.py` checks the setup.
- `tests/`: the pytest suite; see [tests/README.md](tests/README.md).
- `vscode-extension/`: the VS Code extension.
- `protocol/examples.json`: one example of every protocol message, checked by the Python and the extension tests.
- `examples/sample-workspace/`: the folder F5 opens for trying the extension.
- `docs/`: the roadmap, the audits (technical and UX), decision records (`adr/`) and the extension guide.

## Prerequisites

1. Install [Ollama](https://ollama.com) and ensure the service is running.
2. Pull the default model, `qwen3:4b` (2.5 GB):
   ```bash
   ollama pull qwen3:4b
   ```
3. Install [uv](https://docs.astral.sh/uv/), then create the virtual environment from the lockfile:
   ```bash
   uv sync
   ```
   This creates `.venv/` with the exact versions pinned in `uv.lock`. Run the commands below with `uv run`, or activate the environment with `source .venv/bin/activate`.

## Running the Agent

```bash
cd path/to/your/project
uv run --project path/to/Local-Code-Assistant lca run "Create a file hello.py that prints 'Hello, world!'"

# Or activate the environment once, then use lca directly
source path/to/Local-Code-Assistant/.venv/bin/activate
lca run "Add a function add(a, b) to utils/math_ops.py"
lca run --json "Read README.md and summarise it"   # one JSON object on stdout
lca chat                                             # one task per line
lca doctor                                           # is Ollama running, is the model installed?
lca run --help                                       # every option
```

The agent works in the current folder (or `--workspace DIR`) and cannot read or write outside it. Progress, such as each tool it uses, goes to stderr; the answer goes to stdout, and the exit code is 1 when the task failed. Useful options:

- `--model NAME`: any Ollama model; default `qwen3:4b`, with thinking off ([ADR-0012](docs/adr/0012-one-local-model-qwen3.md)).
- `--strategy constrained|native`: how the model calls tools. `constrained`, the default, decodes each step under a JSON schema and is the one that works with small local models ([ADR-0002](docs/adr/0002-constrained-json-tool-calling.md)).
- `--context TEXT`, `--context-stdin`: context for the task, cut to `--context-tokens` (default 1,024) ([ADR-0004](docs/adr/0004-token-budget.md)).
- `--max-steps N`: model steps before the agent gives up (default 10).

The agent's tools are `list_directory`, `read_file`, `write_file` and `edit_file`. `edit_file` replaces an exact piece of text, or adds text at the end of a file; `write_file` replaces an existing file only after the agent has read it. In VS Code, the `allowCommands` setting adds `run_command`, which runs an allowlisted program only after you approve it in a dialog ([ADR-0008](docs/adr/0008-run-commands-allowlist-approval.md)). `lca run` and `lca chat` have no command tool.

`lca doctor` checks that Ollama answers, that the model is installed, can do what the chosen strategy needs and has a large enough context window, and whether it is loaded. It exits 1 when something is wrong, with what to do about it; `--json` prints the report.

`lca serve --stdio` is what editors run: one long-lived process speaking JSON-RPC 2.0 over stdin and stdout, which streams the answer and can stop a request at once. [docs/protocol.md](docs/protocol.md) describes it ([ADR-0005](docs/adr/0005-agent-server-json-rpc-stdio.md)).

`LCA_MOCK_MODEL=1` replaces the model with one that echoes the task, for working on the extension without Ollama.

### VSCode Extension

The `vscode-extension/` folder contains an extension that runs the agent on the open folder, as one `python -m lca serve --stdio` process per window. It needs a Python with the `lca` package installed, such as this repository's `.venv` after `uv sync`.

```bash
cd vscode-extension
npm ci
npm run compile
npm run package:vsix   # optional: build a .vsix for a local install
```

Open the repository root in VS Code and press `F5`. That compiles the extension and opens `examples/sample-workspace` in an Extension Development Host, using this repository's `.venv` Python (see [its README](examples/sample-workspace/README.md)). Run `make setup` first. Then run **Local Code Assistant: Run Query** from the command palette, or use the sidebar. The extension sends your prompt with any `@` files and the current selection, not your open editors. The sidebar shows:

- a timeline of each request: a clock, what the agent is doing, a row per action, and the answer as it is written, with a Stop button
- every request kept in the history, a failed one with the next step to take (start Ollama, choose a model, run again)
- answers rendered as Markdown, with Copy buttons on code
- fuzzy `@` search across the workspace

The agent's file changes open in a diff with Apply and Reject, and Ctrl+Z undoes an applied change. A status bar item shows whether Ollama runs and the model is installed. Click it to choose among the installed models. The settings cover:

- the Python path
- the model
- the Ollama URL
- the tool-calling strategy
- the working directory
- whether the agent may ask to run commands

See [docs/vscode.md](docs/vscode.md) for the commands, change review, the status bar, what is sent to the agent, the settings, the tests and troubleshooting.

## Frontend (VS Code Extension) – Contributor Notes

If you’re joining to improve the extension UI/UX, here’s the quickest path to get productive:

### Dev Setup
- Workspace: `vscode-extension/`
- Install deps: `npm ci` (or `make setup` for everything)
- Lint: `npm run lint`
- Type-check/build: `npm run compile`
- Unit tests: `npm test`; in a real VS Code: `npm run test:integration`
- Package: `npm run package:vsix`
- Run in dev: open the repository root in VS Code → press `F5` → the Extension Development Host opens `examples/sample-workspace` → command palette: “Local Code Assistant: Run Query”.

### Key Files
- `src/extension.ts`
  - Registers the webview view (`localCodeAssistant.history`), manages form state, keeps the history per workspace and the settings for every window (`src/lib/state.ts`, ADR-0015), runs requests through the agent client as a timeline (`src/lib/timeline.ts`, ADR-0016), keeps every outcome in the history (`src/lib/outcome.ts`), and asks for approval before a command runs.
- `src/review.ts`: proposed changes in the diff editor, Apply through `WorkspaceEdit`, Reject, conflict checks.
- `src/workspaceFiles.ts`: the `@` file index, kept current by a file system watcher.
- `src/ollamaStatus.ts`: the status bar item.
- `src/lib/`
  - Logic without VS Code, covered by `npm test`: the agent client (`agentClient.ts`: one process, request ids, cancel, restart with backoff), the protocol's types (`protocol.ts`, checked against `protocol/examples.json`), the context sent (`context.ts`), step lines (`events.ts`), command quoting for the approval dialog (`quote.ts`), message validation, path confinement, proposed changes (`changes.ts`), fuzzy matching (`fuzzy.ts`, `pathIndex.ts`), Ollama's status (`ollama.ts`), Markdown (`markdown.ts`) and the sidebar's HTML.
- `integration/`
  - Tests that run inside VS Code with `@vscode/test-electron`.
- `media/webview.js`, `media/webview.css`
  - The sidebar's script and styles.
- `media/icon.svg`
  - Sidebar icon.
- `dist/extension.js`
  - Built output (do not edit directly; edit `src/extension.ts` and recompile).

### Webview Behaviour
- Form state is kept by `vscode.setState` while the sidebar is hidden, and hydrated from the extension when it opens.
- The extension sends rendered entries (`addEntry`, `replaceEntry`, `setEntries`) and status lines; the webview never re-renders the whole page.
- Typing `@` in the Context field posts `searchFiles`; the extension answers with `fileMatches`, and only the latest answer is shown.
- While a request runs, a live section shows the prompt, a clock and the current action, a row per action and the streamed answer, with a Stop button; Run is disabled until it ends. The extension posts each row and action (`live` messages), and the webview builds them with `textContent`.
- Every request becomes a history entry. A failed or stopped one ends with a card whose buttons post `outcomeAction`.
- Screen readers hear milestones from one hidden `role="status"` element; nothing else is a live region.

### Common Debug Tips
- Output channel: “Local Code Assistant” shows the agent's log (stderr), each step, approvals, applied changes, and when the agent process exits or restarts.
- Developer Tools (Help → Toggle Developer Tools) shows the webview's console.
- To work without Ollama, set `LCA_MOCK_MODEL=1`; add `LCA_MOCK_SCRIPT=<file.json>` to make the mock play a list of replies, such as proposed changes.

## Tests and Checks

```bash
make check   # ruff, ESLint, mypy, tsc and pytest with coverage: what CI runs
make test    # pytest only
```

No test needs Ollama: a fake chat model stands in for it, and every test runs in a temporary folder. `make test-integration` runs the extension's tests inside a real VS Code, which it downloads once. Each audit finding with a test is listed in [tests/README.md](tests/README.md); known bugs not fixed yet would be strict `xfail` tests.

To run the checks before every commit, install the hooks once with `uv run pre-commit install`.

## Automation Shortcuts

Common tasks are available via `make`:

```bash
make setup             # install Python and npm dependencies from the lockfiles
make check             # lint, type checks and tests
make format            # apply ruff fixes and formatting
make audit             # known vulnerabilities in locked dependencies
make build-extension   # build the VS Code extension
make package-extension # build and package the extension into a .vsix
make test-integration  # the extension's tests inside VS Code
make evals             # measure the shipped model setup, 30 trials (about 30 min), then write docs/evals/
make evals-quick       # one repeat of every task in a temporary folder (about 10 min)
make evals-report      # rebuild the evaluation report from its results, without a model
```

## Continuous Integration

GitHub Actions (`.github/workflows/ci.yml`) runs on every push and pull request to `main`. The jobs are:

- Python: ruff, mypy, and pytest with a coverage summary.
- The extension: ESLint, the build and the unit tests on Node 22.
- The extension inside VS Code 1.85.0 and the current stable release, under `xvfb-run`.
- A dependency audit: pip-audit and npm audit. CI has no Ollama, so it never calls a model. Dependabot proposes weekly dependency updates.
