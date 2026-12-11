## Local Code Assistant for VS Code

This extension runs the Local Code Assistant agent (`python -m lca run`) on the open folder and shows its answers in a sidebar. The model runs locally in Ollama; nothing is sent to an external service.

### Setup

From the repository root:

```bash
make setup                          # installs the lca package into .venv
cd vscode-extension && npm run compile
```

Open the repository root (not this folder) in VS Code and press `F5` to launch an Extension Development Host on `examples/sample-workspace`. Use **Local Code Assistant: Run Query** from the command palette, or the sidebar.

### Settings

- `localCodeAssistant.pythonPath`: a Python with the `lca` package installed, such as the repository's `.venv/bin/python` (defaults to `$LOCAL_CODE_ASSISTANT_PYTHON`, else `python3`). Machine-scoped.
- `localCodeAssistant.model`: the Ollama model.
- `localCodeAssistant.toolCalling`: `constrained` (default) or `native`.
- `localCodeAssistant.workingDirectory`: the folder the agent works in (defaults to the first workspace folder). Machine-scoped.

Machine-scoped settings can be set only in user settings, never by a workspace. The extension does not run in untrusted workspaces.

### Commands

- **Local Code Assistant: Run Query**: asks for a task and shows the answer when the agent finishes.
- **Local Code Assistant: Use Selection**: sends the selected code, with an optional instruction.
- **Local Code Assistant: Open History Panel**: shows the sidebar.

See [docs/vscode.md](../docs/vscode.md) for what is sent to the agent, security and troubleshooting.
