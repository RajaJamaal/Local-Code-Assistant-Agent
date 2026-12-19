# Local Code Assistant for VS Code

A coding agent that runs entirely on your machine. A small local model, `qwen3:4b` served by Ollama, reads and changes the files of the open folder. Nothing is sent to an external service, and nothing is written until you review the change in a diff and choose Apply.

## Requirements

- [Ollama](https://ollama.com) with the model: `ollama pull qwen3:4b`
- The agent, the `local-code-assistant` Python package, from the same [release](https://github.com/RajaJamaal/Local-Code-Assistant-Agent/releases/latest):
  ```bash
  uv tool install ./local_code_assistant-0.2.0-py3-none-any.whl
  lca doctor
  ```
- Then set **Local Code Assistant: Python Path** (`localCodeAssistant.pythonPath`) to the Python on the first line of `lca doctor`'s report.

## Use

Click the Local Assistant icon in the activity bar, type a request such as `Add a function add(a, b) that returns a + b to math_ops.py`, and choose Run.

- **Context.** Add files or folders with `@` in the Context field. With **Local Code Assistant: Use Selection**, the selection goes too. Open editors are not sent: the agent reads what it needs.
- **While it works**, the sidebar shows a clock, a row per action and the answer as it streams. Stop ends the request at once.
- **When it finishes**, each proposed change has Review, Apply and Reject. Review opens a diff. An applied change is a normal edit that Ctrl+Z undoes.
- **Every request stays in the history** of this workspace. A failed one says what to do next.

The status bar shows whether Ollama runs and the model is installed. Click it to choose another installed model.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `localCodeAssistant.pythonPath` | `$LOCAL_CODE_ASSISTANT_PYTHON`, else `python3` | The Python with the agent installed. |
| `localCodeAssistant.model` | `qwen3:4b` | The Ollama model. |
| `localCodeAssistant.ollamaUrl` | `OLLAMA_HOST`, else `http://127.0.0.1:11434` | The Ollama server. |
| `localCodeAssistant.allowCommands` | off | Let the agent ask to run programs such as `pytest`. Each command waits for your Run in a dialog. |
| `localCodeAssistant.workingDirectory` | the first workspace folder | The folder the agent may read and change. |
| `localCodeAssistant.toolCalling` | `constrained` | How the model calls tools. |

`pythonPath`, `ollamaUrl`, `allowCommands` and `workingDirectory` can be set only in your user settings, never by a workspace, so a repository you open cannot choose what runs. The extension is disabled in untrusted workspaces.

## Commands

- **Local Code Assistant: Run Query** asks for a task.
- **Local Code Assistant: Use Selection** sends the selected code with an instruction.
- **Local Code Assistant: Open History Panel** shows the sidebar.

[The guide](https://github.com/RajaJamaal/Local-Code-Assistant-Agent/blob/main/docs/vscode.md) covers what is sent to the agent, security and troubleshooting. The [project's README](https://github.com/RajaJamaal/Local-Code-Assistant-Agent#readme) has the evaluation results and the architecture.
