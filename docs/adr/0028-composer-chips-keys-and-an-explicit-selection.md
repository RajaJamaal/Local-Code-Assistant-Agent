# ADR-0028: The composer's chips and keys, and a selection sent only when added

- Status: Accepted
- Date: 2026-12-29
- Phase: 11b (`feat/ux-composer-input`)
- Findings: UX-6, UX-7, and the follow-up of #43 (ADR-0025)

## Context

The UX audit found two problems with how a request is written.

- **UX-6: the context was hidden.**
  - `@` references went in a separate Context field below the prompt. Once picked, a reference was plain text that could be edited into a wrong path.
  - Text selected in the editor was sent with every request from the sidebar. Only a note under the field said so. A selection left from earlier work went with a question that had nothing to do with it. On a laptop CPU that reads about 12 prompt tokens a second, a 100-line selection costs over a minute.
  - **Run Query** from the Command Palette also reused the sidebar's last context entries.
- **UX-7: the keys did not work as people expect.**
  - Only Ctrl+Enter sent a request. Enter started a new line.
  - No key moved to the prompt or added the selection, and the editor and the Explorer had no menu entries for the assistant.
  - Escape did nothing while a request ran.

ADR-0025 also left a follow-up. The agent reads files from disk, so a change that is in the editor but not saved is invisible to it. A warning said so after Apply. Nothing said so before a request.

## Decision

**What goes with a request is shown as chips above the prompt, and the selection is a chip that the user adds. Enter sends. One key adds the selection or moves to the prompt. A request asks first while files have unsaved changes.**

### Chips

- **A chip names one thing sent with the request.** It is an `@` file or folder, or the selection, such as `math_ops.py#4-6`. Its **×** removes it, and so does Backspace in an empty prompt, starting with the last chip.
- **`@` is typed in the prompt.** The file list opens above the caret. A file picked from it becomes a chip, and the `@` text leaves the prompt. **@**, beside the model's name, starts the same search. A reference typed in the prompt and not picked is still sent, as before.
- **The Context field goes.** Notes that older entries kept in their context show as chips when the entry is edited, and Run again still sends them.
- **A file or folder from the Explorer** is added by **Add to Local Code Assistant** in its context menu. Only files in the workspace can be added, outside `.git`, `.vscode`, `.venv` and `node_modules`, as for `@` references.
- **The composer clears once a request starts.** Its prompt and chips move to the transcript, where the request lists them after "With:". The page keeps the draft and its chips itself, so reopening the view does not lose them.

### The selection

- **It is sent only when its chip is shown.** While text is selected in an editor, a dashed chip such as `+ math_ops.py#4-6` offers it. A click adds it. So do **Add Selection to Local Code Assistant** in the editor's context menu and the Command Palette, and Ctrl+Alt+J.
- **The chip holds a copy** of the text when it was added. Selecting other text later does not change it.
- **The history keeps the chip's name, not the text.** Run again does not send the selection, and the transcript shows its name after "With:".
- **Run Query from the Command Palette sends its prompt alone.** It no longer takes the sidebar's context entries or the editor's selection.
- **Whole lines are named correctly.** Selecting lines 4 to 6 with the cursor at the start of line 7 is named `#4-6`, not `#4-7`. The text sent says "lines 4-6" in that case.

### Keys

- **Enter sends, and Shift+Enter starts a new line.** That is what chat composers do. The setting `localCodeAssistant.sendWith` set to `ctrlEnter` keeps the old behaviour: Ctrl+Enter (Cmd+Enter on macOS) sends and Enter starts a new line. **Run**'s tooltip, and the prompt's description for screen readers, name the key in use.
- **Enter does not send** while the file list is open, since it picks a file, nor while an input method is composing text.
- **An empty prompt is not sent.** Enter keeps the cursor in it.
- **Escape stops the request in progress**, from anywhere in the view, unless it closes the file list first.
- **Up in an empty prompt** brings back earlier requests with their chips, newest first. Down goes forward again, and past the newest it brings back the empty prompt with the chips it had.
- **Ctrl+Alt+J (Cmd+Alt+J on macOS)** adds the editor's selection when the editor has focus and text is selected, and otherwise moves to the prompt, opening the view if needed. These are two keybindings with complementary `when` clauses, so the key always does one of them.

### Unsaved files

- **Before a request, the extension asks if files have unsaved changes** in the request's folder or the workspace. The modal names the file, or how many there are with their names below. Its buttons are **Save and Run** and **Run Without Saving**. Closing it sends nothing.
- **A save that fails stops the request**, with a warning that names the file.
- **It covers every unsaved file, not only the ones Apply changed.** The agent and `@` references read from disk either way.

## Why Ctrl+Alt+J

The audit proposed Ctrl+Alt+K. The key had to be free in VS Code, in the extensions people install next to this one, and on common desktops.

- **VS Code 1.151.0's default keybindings**, dumped on Linux, leave Ctrl+Alt with these letters free: A, D, E, H, J, K, L, M, N, P, Q, S, T, U, W, X and Z. A search of `microsoft/vscode` finds no Ctrl+Alt+J, on any platform. Its one Alt+J binding is WinCtrl+Alt+J for notebook cells, which is Ctrl+Alt+J on macOS only, where this extension uses Cmd+Alt+J.
- **Extensions.** Claude Code binds Ctrl+Alt+K, to add an `@` mention to its prompt. The AI extensions installed on the test laptop, Codeium, Roo Code, Gemini Code Assist, Claude Code and MongoDB, take Ctrl+Alt with A, F, R, S, V and X.
- **Desktops.**
  - Ctrl+Alt+L locks the screen on Xfce, Cinnamon, MATE and KDE.
  - Ctrl+Alt+T opens a terminal on Ubuntu's GNOME, the test laptop's desktop.
  - Cmd+Alt+H hides the other apps on macOS.
- **Ctrl+Alt+I** is VS Code's own chat.

J is free in all of these. On Windows, some keyboard layouts type characters with AltGr, which Windows treats as Ctrl+Alt; this was not checked for J. The key can be changed in Keyboard Shortcuts.

## Alternatives considered

- **A setting that sends the selection with every request**, as the audit suggests (`attachSelection`). A forgotten selection then costs minutes of CPU and changes the answer, which is the problem UX-6 describes. Adding a selection is one click on the offer, or one key.
- **A live selection**, sent as it is when the request starts. The chip would then name text that may no longer be selected, and the request would not match what the user saw.
- **Ctrl+Alt+K**, as the audit proposes. Claude Code uses it for the same purpose, and it is installed on the test laptop. Two extensions on one key leave VS Code to pick one.
- **Two keys**, one to add the selection and one to move to the prompt. The `when` clauses already tell the cases apart, and every free key is one fewer for the user.
- **Warn only about files Apply changed.** A file the user changed and did not save misleads the agent just the same.
- **Keep `@` references as text in the prompt.** Text can be edited into a wrong path, and file names with spaces do not work there. A chip is one reference, and its × removes it whole.
- **Ctrl+Enter to send, as before.** Chat composers send with Enter, and the audit asks for it. The setting keeps Ctrl+Enter for people who prefer it.

## Consequences

- **The composer is smaller.** At 200 % zoom, in a view 390 pixels high, it takes about 37 % of the height instead of 57 %.
- **A request sends less by default.** The selection goes only when its chip is shown, and Run Query sends its prompt alone.
- **The webview can send less, and only through the extension.** A request carries a flag for the selection, not its text. The text stays in the extension, and only `addSelection` and `removeSelection` change it (SEC-6).
- **Use Selection is removed.** Add Selection and the prompt replace it.
- **The evaluation does not change.** It calls the agent directly and no task sends context. The agent, its prompts and the model are unchanged, so `make evals-quick` would measure the same code; it was not run.
- **Unit tests cover:**
  - the chips, the offer, Backspace and ×
  - Enter, Shift+Enter and `ctrlEnter`, an empty prompt, and a request in progress
  - Escape, Up and Down, and the @ button
  - the messages and the manifest
  - the line numbers of a selection
  - workspace paths for the Explorer
- **Integration tests in VS Code cover:**
  - Add Selection and its name
  - Run Query without a selection
  - files added from the Explorer
  - each answer to the unsaved-files question
