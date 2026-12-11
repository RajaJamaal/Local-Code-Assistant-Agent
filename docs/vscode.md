# VSCode Integration Guide

This repository ships with a minimal VSCode extension (`vscode-extension/`) that shells out to `scripts/cli/langgraph_agent.py`. Follow these steps to build, run, and configure it.

## Prerequisites

- VSCode 1.85 or newer
- Node.js 18+ (used for building the extension)
- Python environment + Ollama (as described in the root `README.md`)

## Build & Launch

```bash
make setup                          # Python and npm dependencies
cd vscode-extension && npm run compile
npm run package:vsix                # optional: package for a local install
```

Open the repository root in VS Code and press `F5`. That compiles the extension and starts an **Extension Development Host** on `examples/sample-workspace`, already wired to this repository's CLI and `.venv`. Inside that window you can trigger:

- **Local Code Assistant: Run Query** – prompt for any command
- **Local Code Assistant: Use Selection** – send current selection (+ optional instructions) to the CLI
- **Local Code Assistant: Open History Panel** – manually reveal the history sidebar

Responses now appear both in the output channel and in a history-enabled webview sidebar. The sidebar hosts a chat-style form with fields for the prompt, optional context, backend/model selectors, and a temperature slider—mirroring a typical coding assistant UI.

For personal use, you can run `make package-extension` from the repo root to compile and package the latest extension build into a `.vsix` that VSCode can install (`code --install-extension <file>`).

## Configuration

The extension contributes these settings (`File → Preferences → Settings → Extensions → Local Code Assistant`):

| Setting | Description |
| --- | --- |
| `localCodeAssistant.pythonPath` | Python executable used to run the CLI (`python3`, `.venv/bin/python`, etc.). Default: `${env:LOCAL_CODE_ASSISTANT_PYTHON\|python3}` |
| `localCodeAssistant.cliPath` | Path to `scripts/cli/langgraph_agent.py` (relative or absolute). Default: `${env:LOCAL_CODE_ASSISTANT_CLI\|scripts/cli/langgraph_agent.py}` |
| `localCodeAssistant.backend` | `langgraph` for the LLM workflow or `simple` to use the lightweight backend |
| `localCodeAssistant.model` | Ollama model passed via `--model` (ignored in simple mode) |
| `localCodeAssistant.workingDirectory` | Override the working directory, which is also the folder the agent may change; defaults to the first workspace folder |

`pythonPath`, `cliPath` and `workingDirectory` are machine-scoped: set them in your user settings, because a workspace's `.vscode/settings.json` cannot change them. A repository you open therefore cannot choose which program the extension runs. The extension is also disabled in untrusted workspaces (Restricted Mode).

## Security

- **Files.** The agent reads and writes only inside the workspace. Paths are resolved to their real location, symlinks included, and `.git`, `.vscode`, `.venv` and `node_modules` are off limits ([ADR-0007](adr/0007-resolved-path-sandbox.md)). `@` references follow the same rule.
- **Commands.** The agent cannot run commands yet. `run_command` exists, but it is off until Phase 4 adds an approval dialog: allowlisted programs only, no shell, and each command approved by you ([ADR-0008](adr/0008-run-commands-allowlist-approval.md)).
- **The sidebar.** It loads only the extension's own script, under a Content Security Policy with a nonce. File names and responses are always shown as text, and messages from the sidebar are validated.
- **Context.** Context, including open files, goes to the agent over stdin, not on the command line, where other users could see it in `ps`.

## Tips

- Use the `simple` backend when you just need deterministic file operations without waiting for the LLM.
- When using the LangGraph backend, ensure `ollama serve` is running and the target model is pulled (`ollama pull phi4-mini:3.8b`).
- The extension reads JSON output from the CLI; if you change the CLI formatting, run `make check`: `tests/test_cli.py` covers the JSON format.
