# VS Code integration guide

The extension in `vscode-extension/` runs the agent as `python -m lca run` and shows its answers in a sidebar. This guide covers building it, running it and its settings.

## Prerequisites

- VS Code 1.85 or newer
- Node.js 22 (22.22.2 or later), to build and test the extension. With nvm, run `nvm use` in the repository: `.nvmrc` names the version.
- The Python environment and Ollama, as described in the root `README.md`

## Build and launch

```bash
make setup                          # Python and npm dependencies; installs the lca package
cd vscode-extension && npm run compile
npm run package:vsix                # optional: package for a local install
```

Open the repository root in VS Code and press `F5`. That compiles the extension and starts an **Extension Development Host** on `examples/sample-workspace`, already pointed at this repository's `.venv` Python. In that window you can run:

- **Local Code Assistant: Run Query**: type a task.
- **Local Code Assistant: Use Selection**: send the selected code with an instruction.
- **Local Code Assistant: Open History Panel**: show the sidebar.

The sidebar has a prompt, a Context field for `@` references and notes, the model, the tool-calling strategy and a temperature slider. Progress, such as each tool the agent uses, appears in the **Local Code Assistant** output channel while a task runs.

To install the extension for everyday use, run `make package-extension` from the repository root and install the `.vsix` with `code --install-extension <file>`.

## What is sent to the agent

- The prompt.
- Each `@` file or folder named in the prompt or the Context field. A Context entry that starts with `@` is one reference, so file names with spaces work there.
- Notes typed in the Context field without an `@`.
- The selection in the active editor, if there is one.

Open editors are not sent: on a laptop CPU the model reads about 14 prompt tokens per second, so a whole file costs minutes. The agent reads files itself when it needs them, and cuts what it receives to its token budget ([ADR-0004](adr/0004-token-budget.md)).

## Configuration

The extension contributes these settings (`File → Preferences → Settings → Extensions → Local Code Assistant`):

| Setting | Description |
| --- | --- |
| `localCodeAssistant.pythonPath` | A Python with the `lca` package installed: the repository's `.venv/bin/python` after `uv sync`. Default: `${env:LOCAL_CODE_ASSISTANT_PYTHON\|python3}` |
| `localCodeAssistant.model` | The Ollama model (`--model`). Default: `phi4-mini:3.8b` |
| `localCodeAssistant.toolCalling` | `constrained` (default) or `native`: how the model calls tools ([ADR-0002](adr/0002-constrained-json-tool-calling.md)) |
| `localCodeAssistant.workingDirectory` | The folder the agent works in and may change. Default: the first workspace folder |

`pythonPath` and `workingDirectory` are machine-scoped: set them in your user settings, because a workspace's `.vscode/settings.json` cannot change them. A repository you open therefore cannot choose which program the extension runs. The extension is also disabled in untrusted workspaces (Restricted Mode).

## Security

- **Files.** The agent reads and writes only inside the workspace. Paths are resolved to their real location, symlinks included, and `.git`, `.vscode`, `.venv` and `node_modules` are off limits ([ADR-0007](adr/0007-resolved-path-sandbox.md)). `@` references follow the same rule.
- **Commands.** The agent cannot run commands yet. `run_command` exists, but it stays off until Phase 4 adds an approval dialog: allowlisted programs only, no shell, and each command approved by you ([ADR-0008](adr/0008-run-commands-allowlist-approval.md)).
- **The sidebar.** It loads only the extension's own script, under a Content Security Policy with a nonce. File names and responses are always shown as text, and messages from the sidebar are validated.
- **Context.** Context goes to the agent over stdin, not on the command line, where other users could see it in `ps`.

## Troubleshooting

- **"Cannot reach Ollama"**: start Ollama (`sudo systemctl start ollama`, or `ollama serve`).
- **"Ollama has no model named …"**: install the model with `ollama pull <name>`, or pick an installed one.
- **"… cannot run the agent because the lca package is not installed"**: run `uv sync` in this repository and point `localCodeAssistant.pythonPath` at its `.venv/bin/python`.
- **"The agent did not finish within 300 seconds"**: the extension stops a task after five minutes. Try a shorter prompt or fewer `@` files. Phase 4 replaces this limit with streaming and a Stop button.
- To work on the extension without Ollama, set `LCA_MOCK_MODEL=1` in the launch configuration's `env`: the agent then answers at once by echoing the task.
