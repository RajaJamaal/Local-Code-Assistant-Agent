# Local Code Assistant

Local-first LangGraph/LangChain playground for experimenting with file-oriented agents that run entirely on a downloaded Ollama model.

> **Status:** early and under active rework. The LangGraph agent chats with the model but cannot call its file tools yet, and the VS Code extension only works when this repository is the open folder. [docs/ROADMAP.md](docs/ROADMAP.md) lists the planned fixes, and [docs/audit/2026-12-10-audit.md](docs/audit/2026-12-10-audit.md) lists the known issues.

## Project Layout

- `src/` – production code (`agent`, `tools`, `utils`) powering LangGraph and heuristic agents.
- `scripts/cli/` – runnable entry points (heuristic CLI, LangGraph CLI, interactive demo).
- `tests/` – the pytest suite; see [tests/README.md](tests/README.md).
- `examples/sample-workspace/` – the folder F5 opens for trying the extension.
- `vscode-extension/` – the VS Code extension.
- `docs/` – the roadmap, the audit, and the extension guide.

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

## Running the Agents

```bash
# Heuristic (LLM-free) workflow for simple file commands
uv run scripts/cli/local_assistant.py --interactive

# Interactive chat assistant (improved simple agent)
uv run scripts/cli/interactive_assistant.py

# LangGraph agent using the local Ollama model (chat only: it cannot call tools yet)
uv run scripts/cli/langgraph_agent.py --interactive --model phi4-mini:3.8b

# Lightweight heuristic backend (no LLM required)
uv run scripts/cli/langgraph_agent.py --backend simple --interactive

# One-off command with JSON output (used by the VS Code extension)
uv run scripts/cli/langgraph_agent.py "Create hello.py printing hi" --backend simple --json
```

### VSCode Extension

The `vscode-extension/` folder contains an extension that shells out to the LangGraph CLI. For now it needs this repository to be the open workspace folder.

```bash
cd vscode-extension
npm ci
npm run compile
npm run package:vsix   # optional: build a .vsix for a local install
```

Open the repository root in VS Code and press `F5`. That compiles the extension and opens `examples/sample-workspace` in an Extension Development Host, wired to this repository's CLI and `.venv` (see [its README](examples/sample-workspace/README.md)). Run `make setup` first. Then run **Local Code Assistant: Run Query** from the command palette. The extension exposes settings for the Python path, CLI location, working directory, and Ollama model so it can adapt to different setups.

See `docs/vscode.md` for a full walkthrough of the available commands, multi-turn response history, and configuration options.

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
  - Registers the webview view (`localCodeAssistant.history`), manages form state, persists history to `globalState`, shells out to `scripts/cli/langgraph_agent.py`.
  - Suggestions (`@file`) are gathered via `vscode.workspace.findFiles` (limited to 30) and sent to the webview on `hydrate`.
- `media/icon.svg`
  - Sidebar icon.
- `dist/extension.js`
  - Built output (do not edit directly; edit `src/extension.ts` and recompile).

### Webview Behaviour (current)
- Form state is persisted via `vscode.setState` and hydrated from the extension on load.
- “New Chat” clears inputs but keeps past responses visible (for now). History is always shown.
- @-context suggestions appear when typing `@...` in the context box (ensure hydrate/suggestions log shows a non-zero count).
- Backend call errors (e.g., Ollama not running) surface as response text (`Agent execution error: [Errno 111] Connection refused`).

### Common Debug Tips
- Output channel: “Local Code Assistant” shows the CLI args, timeouts, and exit codes.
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

No test needs Ollama: a fake chat model stands in for it, and every test runs in a temporary folder. Known bugs from the audit are strict `xfail` tests; [tests/README.md](tests/README.md) explains them and maps each finding to its test.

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
