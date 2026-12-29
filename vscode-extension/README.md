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

Click the Local Assistant icon in the activity bar, type a request such as `Add a function add(a, b) that returns a + b to math_ops.py` in the box at the bottom, and choose Run.

- **Each request starts fresh.** The agent does not see earlier requests, so add the files it needs with `@`. The transcript above the box keeps them all, oldest first.

- **Ask or Edit.** The toggle above Run chooses what the request may do. Edit, the default, may propose changes; Ask only reads and answers, and changes nothing. Each workspace keeps its own choice.
- **Context.** Type `@` in the prompt to add a file or folder as a chip. To add the selection, choose **Add Selection to Local Code Assistant** in the editor's context menu, or press Ctrl+Alt+J (Cmd+Alt+J on macOS). Only what is on a chip goes with the request. Open editors are not sent: the agent reads what it needs.
- **Keys.** Enter sends, Shift+Enter starts a new line, Up in an empty prompt brings back an earlier request, and Escape stops one.
- **While it works**, the sidebar shows a clock, a row per action and the answer as it streams. Stop ends the request at once.
- **When it finishes**, its changes are listed on one card, with the lines each adds and removes and any problems they leave in Python code. Review opens a diff, and Next proposed file in the diff's title bar opens the next one. An applied change is a normal edit that Ctrl+Z undoes, and Undo apply restores the whole set.
- **Changes waiting for review survive a reload.** They are kept on your machine, in VS Code's storage for the workspace, until they are settled or leave the history.
- **Every request stays in the history** of this workspace. A failed one says what to do next.

The status bar shows whether Ollama runs and the model is installed. Click it, or the model's name beside Run, to choose another installed model.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `localCodeAssistant.pythonPath` | `$LOCAL_CODE_ASSISTANT_PYTHON`, else `python3` | The Python with the agent installed. |
| `localCodeAssistant.model` | `qwen3:4b` | The Ollama model. |
| `localCodeAssistant.ollamaUrl` | `OLLAMA_HOST`, else `http://127.0.0.1:11434` | The Ollama server. |
| `localCodeAssistant.allowCommands` | off | Let the agent ask to run programs such as `pytest`. Each command waits for your Run in a dialog. |
| `localCodeAssistant.workingDirectory` | the first workspace folder | The folder the agent may read and change. |
| `localCodeAssistant.toolCalling` | `constrained` | Advanced: how the model calls tools. Keep `constrained`. |
| `localCodeAssistant.sendWith` | `enter` | Which key sends the prompt: Enter, or `ctrlEnter` for Ctrl+Enter. |
| `localCodeAssistant.temperature` | `0.1` | Advanced: the model's temperature. The evaluation measures 0.1 only. |

`pythonPath`, `ollamaUrl`, `allowCommands` and `workingDirectory` can be set only in your user settings, never by a workspace, so a repository you open cannot choose what runs. The extension is disabled in untrusted workspaces.

## Commands

- **Local Code Assistant: Run Query** asks for a task.
- **Add Selection to Local Code Assistant** (Ctrl+Alt+J) and **Add to Local Code Assistant**, in the editor's and the Explorer's context menus, add to the next request.
- **Local Code Assistant: Open History Panel** shows the sidebar.
- **Local Code Assistant: Choose Ask or Edit Mode** switches the mode for this workspace.
- **Local Code Assistant: Choose Model** picks one of the installed models.
- **Local Code Assistant: Clear History** and **Stop the Request** are also in the sidebar's title bar.

[The guide](https://github.com/RajaJamaal/Local-Code-Assistant-Agent/blob/main/docs/vscode.md) covers what is sent to the agent, security and troubleshooting. The [project's README](https://github.com/RajaJamaal/Local-Code-Assistant-Agent#readme) has the evaluation results and the architecture.
