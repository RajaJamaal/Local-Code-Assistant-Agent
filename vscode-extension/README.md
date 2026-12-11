## VSCode Extension (Local Code Assistant)

This extension shells out to `scripts/cli/langgraph_agent.py` and displays the response inside VSCode.
It is intentionally minimal so you can iterate on the Python agent without shipping data to external services.

### Setup

```bash
cd vscode-extension
npm ci
npm run compile
```

Open the repository root (not this folder) in VS Code and press `F5` to launch an Extension Development Host on `examples/sample-workspace`.
Use the “Local Code Assistant: Run Query” command from the palette to ask the agent for help.

### Settings

- `localCodeAssistant.pythonPath` – Python executable (defaults to `$LOCAL_CODE_ASSISTANT_PYTHON`, else `python3`). Machine-scoped.
- `localCodeAssistant.cliPath` – Path to `scripts/cli/langgraph_agent.py`, relative to the workspace or absolute (defaults to `$LOCAL_CODE_ASSISTANT_CLI`). Machine-scoped.
- `localCodeAssistant.backend` – Choose between `langgraph` (LLM) or `simple` (heuristic) backend.
- `localCodeAssistant.model` – Ollama model passed to the CLI.
- `localCodeAssistant.workingDirectory` – Override working directory (defaults to first workspace folder). Machine-scoped.

Machine-scoped settings can be set only in user settings, never by a workspace. The extension does not run in untrusted workspaces.

### Commands

- **Local Code Assistant: Run Query** – prompts for a free-form question and shows the response when the agent finishes.
- **Local Code Assistant: Use Selection** – sends the current editor selection (optionally with extra instructions) to the CLI, which is handy for quick reviews or file-specific tasks.
