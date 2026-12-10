# Local Code Assistant

Local-first LangGraph/LangChain playground for experimenting with file-oriented agents that run entirely on a downloaded Ollama model.

> **Status:** early and under active rework. The LangGraph agent chats with the model but cannot call its file tools yet, and the VS Code extension only works when this repository is the open folder. [docs/ROADMAP.md](docs/ROADMAP.md) lists the planned fixes, and [docs/audit/2026-12-10-audit.md](docs/audit/2026-12-10-audit.md) lists the known issues.

## Project Layout

- `src/` – production code (`agent`, `tools`, `utils`) powering LangGraph and heuristic agents.
- `scripts/cli/` – runnable entry points (heuristic CLI, LangGraph CLI, interactive demo).
- `tests/manual/` – the three regression scripts that CI runs.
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
npm install
npm run compile
# optional: create .vsix for local install
npm install -g @vscode/vsce
vsce package
```

Open the folder in VSCode and hit `F5` to start an Extension Development Host, then run **Local Code Assistant: Run Query** from the command palette. The extension exposes settings for the Python path, CLI location, working directory, and Ollama model so it can adapt to different setups.

See `docs/vscode.md` for a full walkthrough of the available commands, multi-turn response history, and configuration options.

## Frontend (VS Code Extension) – Contributor Notes

If you’re joining to improve the extension UI/UX, here’s the quickest path to get productive:

### Dev Setup
- Workspace: `vscode-extension/`
- Install deps: `npm install`
- Type-check/build: `npm run compile`
- Package (when network is available): `npx @vscode/vsce package`
- Run in dev: open the repo in VS Code → press `F5` to launch the Extension Development Host → command palette: “Local Code Assistant: Run Query”.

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

## Regression Tests

None of these needs Ollama. A pytest suite replaces them in Phase 1 of the roadmap.

```bash
# Regression test for simple backend (text responses)
uv run tests/manual/test_cli_simple_suite.py

# Validate CLI JSON mode (simple backend)
uv run tests/manual/test_cli_json.py

# Mocked LangGraph backend (exercises CLI JSON mode without Ollama)
LANGGRAPH_AGENT_MOCK=1 uv run tests/manual/test_cli_langgraph_mock.py
```

## Automation Shortcuts

Common tasks are available via `make`:

```bash
make setup           # create .venv from uv.lock
make test-cli        # run simple-backend regression test
make test-json       # run CLI JSON-mode test
make test-llm        # run LangGraph mock-path test
make test-all        # run all three regression tests
make build-extension # install npm deps and build the VSCode extension
make package-extension # build and package VSCode extension into a .vsix
```

## Continuous Integration

GitHub Actions (`.github/workflows/ci.yml`) runs on every push and pull request to `main`: it installs the locked dependencies with uv, runs the three regression tests, and builds the VS Code extension. CI has no Ollama, so it never calls a model.
