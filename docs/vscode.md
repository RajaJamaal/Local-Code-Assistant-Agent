# VS Code integration guide

The extension in `vscode-extension/` runs the agent as one long-lived process per window, `python -m lca serve --stdio`, and shows its answers in a sidebar as the model writes them ([ADR-0005](adr/0005-agent-server-json-rpc-stdio.md), [protocol](protocol.md)). This guide covers building it, running it and its settings.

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
- **Add Selection to Local Code Assistant**: add the editor's selection to the next request. It is also in the editor's context menu, on Ctrl+Alt+J (Cmd+Alt+J on macOS).
- **Add to Local Code Assistant**: add a file or folder to the next request, from the Explorer's context menu.
- **Local Code Assistant: Focus the Prompt**: move to the prompt. Ctrl+Alt+J does this when no text is selected in the editor.
- **Local Code Assistant: Open History Panel**: show the sidebar.
- **Local Code Assistant: Choose Model**: pick one of the models Ollama has installed.
- **Local Code Assistant: Clear History** and **Local Code Assistant: Stop the Request**, also in the sidebar's title bar.

The extension starts when you open its sidebar or run one of its commands, not when VS Code starts.

## The sidebar

The sidebar is a transcript, with the composer pinned below it ([ADR-0027](adr/0027-composer-at-the-bottom.md)):

- **The transcript** holds each request and its answer, labelled **Request** and **Answer**, oldest first. It opens at the newest request, shown from its start, and an answer that arrives is shown the same way. If the view is resized, that request stays at the top until you scroll. A request in progress is the last entry.
- **With no history**, the transcript offers three example requests. Clicking one puts it in the prompt without sending it.
- **The composer** holds:
  - the chips: the `@` files and folders, and the selection, that go with the request
  - the prompt, which grows as you type
  - the **Ask | Edit** toggle
  - **@**, which adds a file or folder
  - the model's name, which opens the model picker
  - **Run**
- **The view's title bar** has **Stop** while a request runs, and **Clear History**.

**Each request starts fresh.** The agent sees neither earlier requests nor their answers. That is on purpose: on a laptop CPU, every extra token in the prompt adds time ([ADR-0004](adr/0004-token-budget.md)). The prompt's placeholder says so. To build on an earlier answer, add the files it changed with `@`.

Its colours come from your VS Code theme, so light, dark and high-contrast themes all work.

**Writing a request** ([ADR-0028](adr/0028-composer-chips-keys-and-an-explicit-selection.md)):

- **Keys.**
  - Enter sends, and Shift+Enter starts a new line. With `localCodeAssistant.sendWith` set to `ctrlEnter`, Ctrl+Enter (Cmd+Enter on macOS) sends and Enter starts a new line.
  - In an empty prompt, Up brings back earlier requests with their chips, newest first, and Down goes forward again.
  - Escape stops the request in progress.
  - Ctrl+Alt+J (Cmd+Alt+J on macOS) adds the editor's selection when there is one, and otherwise moves to the prompt.
- **Chips.** A chip's **×** removes it, and so does Backspace in an empty prompt, starting with the last chip. Once a request starts, its prompt and chips leave the composer for the transcript, where the request lists them after "With:".
- **The selection is sent only when you add it.**
  - While text is selected in the editor, a dashed chip such as `+ math_ops.py#4-6` offers it.
  - A click on that chip adds it. So do **Add Selection to Local Code Assistant** in the editor's context menu, and Ctrl+Alt+J.
  - The chip holds a copy of the text as it was when you added it.
  - **Run again** does not send it again: the history keeps the chip's name, not the text.
- **Unsaved files.** If files in the workspace have changes you have not saved, a request asks first: **Save and Run**, or **Run Without Saving**. The agent reads files from disk, so it would not see those changes.

**Ask and Edit modes** ([ADR-0024](adr/0024-ask-and-edit-modes.md)). The toggle above Run says what the next request may do, with a one-line hint beside it:

- **Edit**, the default: the agent may propose changes for you to review. A short first call decides whether your request asks for any; a greeting or a question cannot change files (ADR-0013).
- **Ask**: the agent only reads and answers. It is offered `list_directory` and `read_file` alone, even with commands allowed, and skips that first call, which takes about 2 s on the test laptop. Its answer ends with "Ask mode: nothing was changed. To make changes, switch to Edit and run again."

Each workspace keeps its own mode, so Ask chosen in one project does not stop another from proposing changes. **Local Code Assistant: Choose Ask or Edit Mode** switches it from the Command Palette. A request's **Details** name its mode, and **Run again** uses the same one.

**`@` references.** Type `@` in the prompt, or choose **@**, to search every file and folder in the workspace. The search is fuzzy: `@extts` finds `src/extension.ts`, and matches in the file name rank first. The matched characters are highlighted. Use the arrow keys and Enter or Tab to pick, and Escape to close the list. The file you pick becomes a chip, and the `@` you typed leaves the prompt. A file or folder can also be added from the Explorer's context menu. The file list is built on the first search and follows files as they are created and deleted. It skips `.git`, `.vscode`, `.venv` and `node_modules`, and holds at most 50,000 files.

**While a request runs**, the sidebar shows it as a timeline ([ADR-0016](adr/0016-show-a-run-as-a-timeline.md)):

- A header with a clock and what the agent is doing now: `Working · 0:42 · Reading math_ops.py`. In Edit mode it starts with "Reading the request": a short call that decides whether you asked for files to change. If you did not, for example on a greeting or a question, the agent cannot propose a change during that request (ADR-0013). Ask mode skips it. While a command waits for your answer, the header says `Waiting for your approval to run python3 -m pytest -q`.
- One row per action, such as `Read README.md` or `Run python3 -m pytest -q`. A failed action is marked **failed**; expand a row to see the tool's output.
- A command's row says **approved** if you chose Run, or **refused** if you did not. It shows the command's output without a click: the first 500 characters, whose first line says whether it succeeded. A refused command is not marked failed, because it never ran ([ADR-0026](adr/0026-keep-command-answers-in-the-timeline.md)).
- The answer as the model writes it. If its changes leave problems in Python code, such as a name used but no longer defined, it cannot answer until it fixes them; if it runs out of steps first, its answer ends with the list of problems (ADR-0014).

<img src="images/timeline/01-running.png" alt="The sidebar during a request: Working, 0:06, Running python3 -m pytest -q, with rows for List, Read math_ops.py, Read missing.py marked failed, and Run python3 -m pytest -q" width="300"> <img src="images/timeline/03-failed-card.png" alt="Two failed requests in the history: one says Ollama cannot be reached, with Check again and Run again; the other stopped after 10 steps, with Run again and Edit prompt" width="300">

**Stop** ends the request within a second. It is in the request's header, in the view's title bar, and in the Command Palette as **Local Code Assistant: Stop the Request**. There is no time limit, and one request runs at a time. While the sidebar is visible, VS Code's progress bar runs on the view; when it is hidden, a notification shows the progress, with **Cancel**, and says how the request ended.

**Every request stays in the history**, whether it answered, failed or was stopped. Its actions are kept under **N actions**, collapsed. The summary names the commands it ran or refused, such as **4 actions, 1 command run**.

- **An answer** is rendered as Markdown, and each code block has a **Copy** button. **Copy** under the answer copies all of it.
- **A failed request** ends with a card that says what went wrong and offers the next step:

  | Failure | Buttons |
  | --- | --- |
  | Ollama does not answer | **Check again** (checks Ollama now), **Run again** |
  | The model is not installed | **Choose a model**, **Run again** |
  | Python cannot start the agent | **Open setting** (`localCodeAssistant.pythonPath`) |
  | The step limit, or too many failed actions | **Run again**, **Edit prompt**, and a hint to narrow the request or add an `@` file |
  | Anything else | **Show output**, **Run again** |

- **A stopped request** says after how many steps, with **Run again** and **Edit prompt**.

**Run again** sends the same prompt, chips and settings, without the selection. **Edit prompt** puts the prompt and its chips back in the composer.

Under each request is its time, how long it took and its number of steps. **Details** shows the model, the tool-calling strategy, the temperature, the tokens read and written, and how long each model call took.

**Screen readers** hear the milestones only: "Started", the current action at most every 5 seconds, and how the request ended, such as "Answer ready: 2 changes proposed". The streamed answer is not announced word by word. Each request is an article named after its prompt, and each change's buttons name the file, such as "Apply math_ops.py".

Each workspace keeps its own history, so one project's prompts and answers never show in another's sidebar. The model and the other settings are shared by every window ([ADR-0015](adr/0015-history-per-workspace.md)).

**Clear History**, in the view's title bar and the Command Palette, removes all answers in this workspace, after asking.

## Reviewing changes

The agent never writes files itself ([ADR-0006](adr/0006-review-changes-before-applying.md)). The changes it wants to make are listed on a card under its answer. The card's header gives the number of files and the lines added and removed, such as "2 files · +3 −3", and holds its one primary button, **Apply all**, beside **Reject all** (**Apply** and **Reject** when one file waits). Each file's row shows its name, then its folder, its own lines added and removed, and its status. When the sidebar is hidden, a notification offers the same.

- **Review** opens VS Code's diff editor: the file as it is now on the left, the agent's proposal on the right. The diff editor's title bar has **Apply**, **Reject** and **Next proposed file** (the down arrow), which opens the next file of the set that waits for review.
- **Apply** writes the change through the editor, so **Ctrl+Z** undoes it, then saves the file. When more than one file waits, each row has its own **Apply** and **Reject**.
- **Reject** drops the change. Nothing is written.
- **Problems.** When the changes leave problems in Python code, such as an import of a name that no longer exists, the card lists them, and its button says **Apply all anyway**. It asks before applying ([ADR-0014](adr/0014-cache-the-gate-and-hold-the-answer.md)).
- **Undo apply** restores the files of the set's applied changes as they were before, in one step, and the changes wait for review again. A file the change created is deleted.
- **Apply all** and **Reject all** are in the Command Palette too, while changes wait.

If the file changed since the agent read it, for example because you edited it meanwhile, Apply asks before replacing your version. Undo apply asks the same before replacing edits made since Apply.

**If VS Code does not save the file**, for example because the file is read-only or changed on disk meanwhile, VS Code says why. The change stays in the editor, unsaved, and counts as applied, so Undo apply still works. A warning names the file: save it before your next request, because the agent reads files from disk. The same goes for a file Undo apply restores ([ADR-0025](adr/0025-report-a-change-not-saved.md)).

**Changes survive a reload.** Changes waiting for review, and what applied ones replaced, are kept in VS Code's storage for this workspace. A reload or a restart of VS Code keeps them, and Undo apply still works after it. A change set is deleted once nothing in it can be applied or undone, when its answer leaves the history (the last 20 are kept), or when you clear the history ([ADR-0023](adr/0023-keep-proposals-across-reloads.md)). Changes proposed by versions before 0.3 still come back expired.

## The status bar and the model

The status bar item on the right shows Ollama and the model the next request will use:

| Item | Meaning |
| --- | --- |
| `○ qwen3:4b` | Ollama runs and the model is installed. It loads on the next request. |
| `● qwen3:4b` | The model is loaded in memory, so the next request starts at once. |
| spinning icon | A request is running, or the first check has not finished. |
| `⚠ name` | Ollama does not have this model. The tooltip gives the `ollama pull` command. The extension never downloads a model. |
| `Ollama offline` | Ollama does not answer. The tooltip says why, such as `ECONNREFUSED`. |

Click it, or the model's name beside **Run** in the sidebar, to choose from the installed models. The list shows each model's size, parameters and quantization, and which one is loaded. A model that is not installed cannot be chosen. The choice applies to the next requests and is remembered. It does not change the `localCodeAssistant.model` setting.

The extension checks Ollama in these cases:

- when it starts
- every 30 seconds while the window has focus
- when the window regains focus
- after each request

Each check is three GET requests: `/api/version`, `/api/tags` and `/api/ps` ([ADR-0010](adr/0010-extension-reads-ollama-status.md)).

Opening the sidebar starts the agent and loads the model, so a request sent a little later skips the load: on the development laptop the first step took 9 s instead of 38 s. The agent stays running for the next requests, and Ollama keeps the model loaded for 30 minutes after the last one. The **Local Code Assistant** output channel shows the agent's log, each step, and any restart.

To install the extension for everyday use, run `make package-extension` from the repository root and install the `.vsix` with `code --install-extension <file>`.

## What is sent to the agent

- The prompt.
- Each `@` file or folder on a chip or named in the prompt. A chip is one reference, so file names with spaces work there. In the prompt, a reference ends at the first space.
- The selection, only when its chip is shown.
- For a request made before 0.3, run again: the notes it kept with its context.

**Local Code Assistant: Run Query** sends its prompt alone, without the composer's chips or the selection.

Open editors are not sent: on a laptop CPU the model reads about 14 prompt tokens per second, so a whole file costs minutes. The agent reads files itself when it needs them, and cuts what it receives to its token budget ([ADR-0004](adr/0004-token-budget.md)).

## Configuration

The extension contributes these settings (`File → Preferences → Settings → Extensions → Local Code Assistant`):

| Setting | Description |
| --- | --- |
| `localCodeAssistant.pythonPath` | A Python with the `lca` package installed: the one `lca doctor` shows, or a clone's `.venv/bin/python` after `uv sync`. Default: `${env:LOCAL_CODE_ASSISTANT_PYTHON\|python3}` |
| `localCodeAssistant.model` | The Ollama model, unless another installed model is chosen with **Choose Model**. Default: `qwen3:4b` |
| `localCodeAssistant.toolCalling` | Advanced: `constrained` (default) or `native`, how the model calls tools. Keep `constrained`: `native` is unreliable with small models ([ADR-0002](adr/0002-constrained-json-tool-calling.md), [ADR-0012](adr/0012-one-local-model-qwen3.md)) |
| `localCodeAssistant.sendWith` | `enter` (default): Enter sends and Shift+Enter starts a new line. `ctrlEnter`: Ctrl+Enter (Cmd+Enter on macOS) sends and Enter starts a new line |
| `localCodeAssistant.temperature` | Advanced: the model's temperature, from 0 to 1. Default: `0.1`, the only value the evaluation measures ([evals](evals/README.md)) |
| `localCodeAssistant.workingDirectory` | The folder the agent works in and may change. Default: the first workspace folder |
| `localCodeAssistant.allowCommands` | Let the agent ask to run programs such as `pytest`, `git` or `npm`. Each command needs your approval. Default: off |
| `localCodeAssistant.ollamaUrl` | The Ollama server, such as `http://127.0.0.1:11434`. Empty, the default, uses `OLLAMA_HOST`, then `http://127.0.0.1:11434`, as the agent does |

Versions before 0.3 chose tool calling and the temperature in the sidebar. If you had changed either there, the extension says once which value it no longer uses, with **Open Settings**. It does not write your settings for you ([ADR-0027](adr/0027-composer-at-the-bottom.md)).

`pythonPath`, `workingDirectory`, `allowCommands` and `ollamaUrl` are machine-scoped: set them in your user settings, because a workspace's `.vscode/settings.json` cannot change them. A repository you open therefore cannot choose which program the extension runs, or turn commands on. Changing one of these settings, or the workspace folders, restarts the agent. The extension is also disabled in untrusted workspaces (Restricted Mode).

## Security

- **Files.** The agent reads and writes only inside the workspace. Paths are resolved to their real location, symlinks included, and `.git`, `.vscode`, `.venv` and `node_modules` are off limits ([ADR-0007](adr/0007-resolved-path-sandbox.md)). `@` references follow the same rule.
- **Commands.** Off unless you turn on `allowCommands`. Then the agent may ask to run an allowlisted program (`python`, `python3`, `pytest`, `ruff`, `mypy`, `git`, `node`, `npm`) with a list of arguments and no shell. A dialog shows the exact command, which step of which request asked for it, such as `Requested at step 3 of "Run the tests"`, and the folder. The command runs only if you choose **Run**, and the request's timeline keeps your answer. Arguments are shown quoted, with newlines and other control characters escaped, so nothing can hide in a long argument. An approved command runs with your permissions and can reach outside the workspace, so read it first ([ADR-0008](adr/0008-run-commands-allowlist-approval.md)).
- **Changes.** Nothing is written until you choose Apply, and Apply asks before replacing a file that changed since the agent read it ([ADR-0006](adr/0006-review-changes-before-applying.md)).
- **Proposals on disk.** Changes waiting for review, and the content that applied ones replaced, are kept on your machine in VS Code's storage for the workspace, so that a reload keeps them: on Linux, `~/.config/Code/User/workspaceStorage/<id>/local-dev.local-code-assistant/proposals/`. Clear history deletes them. A saved file is checked before use, and only for the workspace's own folders ([ADR-0023](adr/0023-keep-proposals-across-reloads.md)).
- **The sidebar.** It loads only the extension's own script, under a Content Security Policy with a nonce. Answers are rendered as Markdown with raw HTML and images turned off, and links work only for `http`, `https` and `mailto` ([ADR-0009](adr/0009-markdown-answers-in-the-sidebar.md)). File names and prompts are always shown as text, and messages from the sidebar are validated.
- **Ollama.** The extension only reads Ollama's status. It never pulls, deletes or loads a model ([ADR-0010](adr/0010-extension-reads-ollama-status.md)).
- **The agent process.** The extension talks to it over its stdin and stdout only, so no port is opened and the context never appears on a command line, where other users could see it in `ps`.

## Tests

```bash
cd vscode-extension
npm test                  # unit tests: node:test and jsdom, no VS Code needed
npm run test:integration  # the extension inside a real VS Code
```

`npm run test:integration` (or `make test-integration` from the root) downloads VS Code into `vscode-extension/.vscode-test/` once. It then starts VS Code with the extension and a temporary workspace, and runs `integration/suite/*.test.ts`. The tests cover:

- review, Apply with undo, Reject and conflicts
- `@` search following file changes
- the model picker
- the temperature and tool-calling settings, and Clear History
- adding the selection and files, and the question about unsaved files

The agent is the real `python -m lca serve --stdio` with `LCA_MOCK_MODEL=1`. `LCA_MOCK_SCRIPT` names a JSON file of replies for the mock to play in order, so a test can make it propose changes. The status bar and the picker talk to a stub Ollama API on a free port. Set `VSCODE_VERSION` to test another version: CI runs 1.85.0 and stable under `xvfb-run`. Locally the test window opens on your screen. The runner is a few lines in `integration/suite/harness.ts` rather than mocha: the current mocha releases fail `npm audit` or are ESM-only.

## Troubleshooting

- **The status bar says `Ollama offline`**: start Ollama, then click the item to check again. If Ollama runs elsewhere, set `localCodeAssistant.ollamaUrl`.

- **Check the setup first**: `lca doctor` checks that Ollama answers, the model is installed and fits the token budget, and whether it is loaded. Its first line is the Python it runs with, which `localCodeAssistant.pythonPath` needs. From a clone, run `.venv/bin/python -m lca doctor`.
- **"Cannot reach Ollama"**: start Ollama (`sudo systemctl start ollama`, or `ollama serve`).
- **"Ollama has no model named …"**: install the model with `ollama pull <name>`, or pick an installed one.
- **"… cannot run the agent because the lca package is not installed"**: install the agent (the README's Quick start), then set `localCodeAssistant.pythonPath` to the Python that `lca doctor` shows. From a clone, that is `.venv/bin/python` after `uv sync`.
- **"The agent exited with code …"**: the agent process stopped. The output channel shows why. The next request starts it again, after a pause that grows from 1 to 30 seconds if it keeps failing.
- **"The agent is still working on another request"**: one request runs at a time. Stop the current one first.
- To work on the extension without Ollama, set `LCA_MOCK_MODEL=1` in the launch configuration's `env`: the agent then answers at once by echoing the task.
