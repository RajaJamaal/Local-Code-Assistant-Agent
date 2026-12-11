# Local Code Assistant

A coding agent that runs on your laptop: a small Ollama model (`phi4-mini:3.8b` by default) drives a LangGraph loop that reads and changes files in one project folder, from the command line or a VS Code sidebar. Nothing leaves your machine.

> **Status:** early and under active rework. The agent creates and edits files with phi4-mini on a laptop CPU, typically in 20 to 40 seconds per task. File writes are not reviewed yet: Phase 5 adds a diff and an Apply button. [docs/ROADMAP.md](docs/ROADMAP.md) lists what comes next, and [docs/audit/2026-12-10-audit.md](docs/audit/2026-12-10-audit.md) the issues it answers.

## Project Layout

- `src/lca/`: the `lca` package. `agent/` holds the LangGraph loop, the tool-calling strategies, the prompt and the token budget; `tools/` the file tools and `run_command`; `sandbox.py` confines them to the workspace; `cli.py` is the `lca` command.
- `tests/`: the pytest suite; see [tests/README.md](tests/README.md).
- `vscode-extension/`: the VS Code extension.
- `examples/sample-workspace/`: the folder F5 opens for trying the extension.
- `docs/`: the roadmap, the audit, decision records (`adr/`) and the extension guide.

## Prerequisites

1. Install [Ollama](https://ollama.com) and ensure the service is running.
2. Pull a compatible model (default is `phi4-mini:3.8b`):
   ```bash
   ollama pull phi4-mini:3.8b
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
lca run --help                                       # every option
```

The agent works in the current folder (or `--workspace DIR`) and cannot read or write outside it. Progress, such as each tool it uses, goes to stderr; the answer goes to stdout, and the exit code is 1 when the task failed. Useful options:

- `--model NAME`: any Ollama model; default `phi4-mini:3.8b`.
- `--strategy constrained|native`: how the model calls tools. `constrained`, the default, decodes each step under a JSON schema and is the one that works with phi4-mini ([ADR-0002](docs/adr/0002-constrained-json-tool-calling.md)).
- `--context TEXT`, `--context-stdin`: context for the task, cut to `--context-tokens` (default 1,024) ([ADR-0004](docs/adr/0004-token-budget.md)).
- `--max-steps N`: model steps before the agent gives up (default 8).

The agent's tools are `list_directory`, `read_file`, `write_file` and `edit_file`. `edit_file` replaces an exact piece of text, or adds text at the end of a file; `write_file` replaces an existing file only after the agent has read it. Commands (`run_command`) stay off until Phase 4 adds approval.

`LCA_MOCK_MODEL=1` replaces the model with one that echoes the task, for working on the extension without Ollama.

### VSCode Extension

The `vscode-extension/` folder contains an extension that runs the agent (`python -m lca run`) on the open folder. It needs a Python with the `lca` package installed, such as this repository's `.venv` after `uv sync`.

```bash
cd vscode-extension
npm ci
npm run compile
npm run package:vsix   # optional: build a .vsix for a local install
```

Open the repository root in VS Code and press `F5`. That compiles the extension and opens `examples/sample-workspace` in an Extension Development Host, using this repository's `.venv` Python (see [its README](examples/sample-workspace/README.md)). Run `make setup` first. Then run **Local Code Assistant: Run Query** from the command palette, or use the sidebar. The extension sends your prompt with any `@` files and the current selection, not your open editors. Its settings cover the Python path, the model, the tool-calling strategy and the working directory.

See [docs/vscode.md](docs/vscode.md) for the commands, what is sent to the agent, the settings and troubleshooting.

## Frontend (VS Code Extension) – Contributor Notes

If you’re joining to improve the extension UI/UX, here’s the quickest path to get productive:

### Dev Setup
- Workspace: `vscode-extension/`
- Install deps: `npm ci` (or `make setup` for everything)
- Lint: `npm run lint`
- Type-check/build: `npm run compile`
- Package: `npm run package:vsix`
- Run in dev: open the repository root in VS Code → press `F5` → the Extension Development Host opens `examples/sample-workspace` → command palette: “Local Code Assistant: Run Query”.

### Key Files
- `src/extension.ts`
  - Registers the webview view (`localCodeAssistant.history`), manages form state, persists history to `globalState`, and runs the agent with `python -m lca run --json --context-stdin`.
  - Suggestions (`@file`) are gathered via `vscode.workspace.findFiles` (limited to 30) and sent to the webview on `hydrate`.
- `src/lib/`
  - Logic without VS Code, covered by `npm test`: the agent's command line (`cliArgs.ts`), the context sent (`context.ts`), reading the agent's result and failures (`agentOutput.ts`), message validation, path confinement and the sidebar's HTML.
- `media/webview.js`, `media/webview.css`
  - The sidebar's script and styles.
- `media/icon.svg`
  - Sidebar icon.
- `dist/extension.js`
  - Built output (do not edit directly; edit `src/extension.ts` and recompile).

### Webview Behaviour (current)
- Form state is persisted via `vscode.setState` and hydrated from the extension on load.
- “New Chat” clears inputs but keeps past responses visible (for now). History is always shown.
- @-context suggestions appear when typing `@...` in the context box (ensure hydrate/suggestions log shows a non-zero count).
- Failures (Ollama not running, a missing model, a timeout) appear as an error with what to do about it, not as a response.

### Common Debug Tips
- Output channel: “Local Code Assistant” shows the agent's arguments, its progress (each model step and tool), timeouts and exit codes.
- Developer Tools console: look for `[local-code-assistant/webview]` logs; if suggestions don’t show, check the hydrate log and the `findFiles` limit.
- If the UI “resets” when switching tabs, confirm `hydrate` is firing and `vscode.setState` is being applied in the webview.

### UX Ideas to Consider
- Optional “Show history” toggle (hide history by default on first load).
- Validate context entries (drop stray `@` tokens, surface missing files).
- Add lightweight status/streaming indicator on Run.
- Make context suggestions scrollable and compact when many files are present.

## Tests and Checks

```bash
make check   # ruff, ESLint, mypy, tsc and pytest with coverage: what CI runs
make test    # pytest only
```

No test needs Ollama: a fake chat model stands in for it, and every test runs in a temporary folder. Each audit finding with a test is listed in [tests/README.md](tests/README.md); known bugs not fixed yet would be strict `xfail` tests.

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
```

## Continuous Integration

GitHub Actions (`.github/workflows/ci.yml`) runs on every push and pull request to `main`, in three jobs: Python (ruff, mypy, pytest with a coverage summary), the extension (ESLint and the build on Node 22), and a dependency audit (pip-audit and npm audit). CI has no Ollama, so it never calls a model. Dependabot proposes weekly dependency updates.
