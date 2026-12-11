# ADR-0006: The extension applies the agent's changes after review

- Status: Accepted
- Date: 2026-12-11
- Phase: 5 (`feat/extension-ux`)
- Findings: none directly; the roadmap's change review

## Context

Until now the agent wrote files itself, as soon as the model asked. A small model makes destructive mistakes: in Phase 3, asked to add a function to a file, phi4-mini replaced the whole file with just that function. The read-before-overwrite rule and `edit_file` make this rarer, but they cannot catch a wrong change, only a careless one.

A direct write also bypasses the editor:

- **Undo.** Ctrl+Z does not undo a change made on disk behind VS Code's back.
- **Unsaved edits.** If the file is open with unsaved edits, the editor and the disk now disagree, and saving overwrites the agent's change, or reloading loses the user's.
- **No diff.** The user sees the change only by opening the file.

## Decision

**The agent proposes; the editor applies.** In review mode, which the server uses unless an editor turns it off (`reviewChanges: false` in `initialize`), the file tools write nothing. Each write or edit becomes a proposed change: the path, the content the agent read first (absent for a new file) and the new content. Later steps of the same task read, list and edit through the proposed changes, so a task that creates a file and then edits it works as before. A file written back to its original content is not a change. The chat result carries the changes in `changes`.

**Review in a diff editor.** The extension lists the proposed files under the answer. Each opens VS Code's diff editor: the file as it is now on the left, the proposal on the right. The diff editor's title bar and the sidebar offer **Apply** and **Reject**, for one file or for all of them.

**Apply through `WorkspaceEdit`.** An applied change goes through `vscode.workspace.applyEdit`, as a refactoring would: it replaces the document's text, or creates the file. The editor records it, so Ctrl+Z undoes it, and an open document keeps its line endings. The file is then saved, so the next request reads what the user sees.

**Check for conflicts.** Before applying, the extension compares the file as it is now, unsaved edits included, with the content the agent read. If they differ, or a file the agent created has appeared meanwhile, it asks before replacing it.

**Commands keep their own approval.** `run_command` already asks before each command (ADR-0008). Its output cannot be reviewed as a diff afterwards, so it is approved before it runs.

## Alternatives considered

- **Write, then offer undo.** Undo of a write made outside the editor is not reliable, and a wrong write is visible, for example to a running dev server, before the user decides.
- **Let the extension apply each write as it happens, through `WorkspaceEdit`.** Undo works, but nothing is reviewed, and a task that fails halfway leaves half of its changes behind.
- **Send the model's edits (old text, new text) instead of whole files.** Smaller, but the extension would have to redo the agent's matching, and `write_file` replaces a whole file anyway. Whole contents are at most 256 KiB per file (the write limit).
- **Git stash or a branch per task.** Heavy, needs a repository, and conflicts with the user's own uncommitted work.

## Consequences

- Nothing in the workspace changes until the user chooses Apply. The roadmap's acceptance criterion "no file changes without Apply" holds by construction.
- A task that builds on its own earlier changes sees them within the task, but the next task sees only what was applied.
- A proposed change lives in the extension's memory until applied or rejected; reloading the window drops it.
- `lca run` and `lca chat` keep writing directly: there is no editor to review in. The protocol keeps `reviewChanges: false` for an editor that wants that too.
- Tests and editor integration tests need a model that makes changes without Ollama: `LCA_MOCK_SCRIPT` names a JSON file of replies for the mock model to play.
