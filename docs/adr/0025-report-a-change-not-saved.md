# ADR-0025: Count a change VS Code did not save as applied, and say it is not saved

- Status: Accepted
- Date: 2026-12-27
- Phase: 12b follow-up (`fix/apply-unsaved`)
- Findings: none; found while fixing the integration tests in #42

## Context

Apply writes a change through a `WorkspaceEdit`, so Ctrl+Z undoes it. It then saves the file, so that the agent's next request reads what the user sees ([ADR-0006](0006-review-changes-before-applying.md)). Undo apply restores the files the same way, and saves them.

Both ignored the result of `save()`. VS Code can refuse a save, for example:

- when the file changed on disk since VS Code read it and its size differs ("File Modified Since")
- when the file is read-only.

VS Code then shows its own error, with the ways out that fit the cause, such as Compare and Overwrite. The document stays unsaved. The extension still marked the change applied and logged "Applied a.py". The agent reads files from disk, so its next request saw the old file, and nothing in the extension said so.

#42 found this: a flaky integration test made Apply's save fail in VS Code 1.85.0.

## Decision

**A change VS Code did not save still counts as applied, and the extension says it is not saved.** The maintainer chose this.

- The change is in the editor, as Apply promised, and Ctrl+Z undoes it. Its status is *applied*, so Undo apply works on it.
- A warning names the file: "The change is applied, but VS Code did not save a.py. The agent reads files from disk, so save it before your next request."
- Apply all gives one warning for every such file: "Applied 2 of 2 changes, but VS Code did not save a.py. …"
- The output log says "Applied a.py, but VS Code did not save it".
- Undo apply does the same. The restored text stays in the editor, the changes wait for review again, and a warning names the files not saved.
- The warning has no button. VS Code's own error already offers the ways out.

## Alternatives considered

- **Treat it as not applied.** The extension would take the edit back out of the editor and leave the change waiting. The user would lose what Apply did, while VS Code's error offers to finish the save. Taking the edit back is another edit, which could fail in turn.
- **A status of its own on the card**, "applied, not saved", until the file is saved. The extension would have to follow each file's saves, and keep the state across a reload, when VS Code may restore the unsaved text itself. The editor's tab already marks an unsaved file, and the warning says what it means for the agent.
- **Retry the save.** A refused save fails again for the same reason until the user acts.

## Consequences

- The card stays true: the change is applied, in the editor. The warning and VS Code's own error say that the disk does not hold it yet.
- The agent's next request still reads the disk. Nothing stops the user from sending it before saving, but the warning tells them to save first.
- The integration tests make the save fail by making `a.py` read-only. The editor can still change it, because VS Code opens such a file read-only only if `files.readonlyFromPermissions` is set. The operating system then refuses the write, except for root. The tests check Apply, Apply all and Undo apply in VS Code 1.85.0 and stable.
