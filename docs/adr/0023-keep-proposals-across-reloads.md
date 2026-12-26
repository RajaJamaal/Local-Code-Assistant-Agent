# ADR-0023: Keep proposed changes across reloads, in the workspace's storage

- Status: Accepted
- Date: 2026-12-26
- Phase: 12a (`feat/ux-change-review`)
- Findings: UX-3, UX-5 ([UX audit](../audit/2026-12-17-ux-audit.md))

## Context

The extension kept each proposed file's content in memory only (`ChangeStore`), and a window reload marked every change still waiting "expired: the window was reloaded" (UX-3). Reloads are common: VS Code asks for one after an extension is installed or updated, and after some settings change. On the target laptop a proposal takes one to four minutes of CPU, and a reload threw it away.

The UX audit also asks for an undo of an applied change set (UX-5). Undo needs what each applied change replaced, which the extension dropped once the request ended.

The history has been kept per workspace in `workspaceState` since [ADR-0015](0015-history-per-workspace.md). One more fact shaped the decision: while VS Code runs extension tests, it keeps all its storage in memory (`useInMemoryStorage` is set whenever `extensionTestsLocationURI` is). `workspaceState` therefore never reaches the disk between two test sessions. Files the extension writes itself do.

## Decision

Each change set is saved as one JSON file, `<set id>.json`, in `proposals/` under the extension's storage folder for the workspace (`ExtensionContext.storageUri`). The file holds:

- each change's path, the content the agent read, the proposed content and the change's status
- the problems the changes leave in Python code ([ADR-0014](0014-cache-the-gate-and-hold-the-answer.md))
- the answer that proposed them, as the history keeps it

**When it is written.** When the set is proposed, before the request resolves, so a reload straight after keeps it. Again after each Apply, Reject and Undo apply. Writes go one after another, so the last one wins, and deactivation waits for them.

**When it is deleted.**

- once nothing in the set can still be applied or undone, that is, when every change is rejected
- when its answer leaves the history, which keeps the last 20
- when the history is cleared; Clear history now says how many proposed changes it discards

**On activation, before the sidebar is drawn.** Every file is read and checked before anything in it is used:

- its shape, field by field
- change ids that belong to its set
- a root that is one of the workspace's folders or the configured working directory
- a size of at most 16 MiB

A valid set is restored, and the history's statuses are brought in line with it: a pending change stays pending. If the history has lost a set's answer, the answer is put back. Other files are deleted. A change shown as pending whose set was not restored, as in history saved before 0.3, comes back expired. Paths are checked again when a change is applied ([ADR-0007](0007-resolved-path-sandbox.md)).

**Undo apply** uses the content kept for each applied change. It restores the set's files in one `WorkspaceEdit`, after the conflict check run in reverse: a file that no longer holds what Apply wrote is restored only if the user says so. A file the change created is deleted. The changes then wait for review again.

## Alternatives considered

- **Keep the contents in `workspaceState`.** VS Code keeps every Memento in its state database and loads it for the extension at startup. Proposed files of up to 256 KiB each would grow that database, and the audit recommends `storageUri` for content. The history stays in `workspaceState`.
- **Keep them in `globalState` or `globalStorageUri`.** Shared by every workspace: one project's code would sit with another's, the leak that ADR-0015 closed.
- **Let the history decide which sets to keep.** The first version deleted every set whose answer was not in the history. In the integration test, the history did not survive the first session, because of the in-memory storage above, so the waiting proposal was deleted. A crash before VS Code writes its state would lose a proposal the same way. A set that carries its answer does not depend on that write.
- **Delete a set as soon as every change is settled**, as the audit suggested. Undo apply would then not survive a reload. Applied sets are kept instead, within the 20 answers of the history.
- **Reload the window inside the integration test** (`workbench.action.reloadWindow`). That would end the test run. The tests start VS Code twice on the same workspace and profile instead: the first session closes with a proposal waiting, and the second applies it.

## Consequences

- Proposed content, and the content each applied change replaced, is now written to disk. It stays on the user's machine, in VS Code's storage for the workspace: on Linux, `~/.config/Code/User/workspaceStorage/<id>/local-dev.local-code-assistant/proposals/`. The README and the extension guide say so. Clear history deletes it.
- A reload, or a restart of VS Code, no longer loses a proposal, and Undo apply still works after one.
- Undo apply deletes a file the change created, but not a folder that Apply created for it.
- A diff editor that VS Code restores after a reload can show an empty proposal until the extension activates. The extension now activates when such a document is read (`onFileSystem:lca-proposed`), and has VS Code read its restored proposals again.
- The multi-file diff editor (`vscode.changes`) is not used. Whether it works at 1.85 without an experimental setting is unverified, so it is a follow-up. **Next proposed file** in the diff editor's title is the way to review a set in order at 1.85.
- An answer that leaves problems lists them twice: at the end of the answer, where ADR-0014 keeps them for clients that show only text, and on the change card. The protocol sends them apart, as `problems`, so the card does not parse the answer.
