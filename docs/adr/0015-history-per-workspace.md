# ADR-0015: Keep the history per workspace, and the settings for every window

- Status: Accepted
- Date: 2026-12-17
- Phase: 8 follow-up (`fix/history-per-workspace`)
- Findings: UX-3 (in part), from the [UX audit](../audit/2026-12-17-ux-audit.md)

## Context

The sidebar saved its form and its history together, under one key in `globalState` (`localCodeAssistant.state`). VS Code shares `globalState` across every window, so every workspace showed the same history:

- One client's prompts, answers and file names showed in another project's sidebar, for example during a screen share or a demo.
- Each saved answer records the folder it ran in (`cwd`), so the leak included paths.
- The form also kept the last prompt and its context entries, though they were cleared on load.

The UX audit rated this, with proposals that expire on reload, as UX-3 (High). The release (Phase 9) should not ship it, and Phase 10 (the run timeline) should not grow to carry it, so it is fixed in a small pull request of its own.

## Decision

**The history is kept in `workspaceState`** under `localCodeAssistant.history`. Each workspace has its own, and a window with no folder has its own as well.

**The settings stay in `globalState`** under `localCodeAssistant.form`, so the chosen model and tool-calling strategy follow the user. The prompt and the context entries are not saved with them, because they name the workspace's code.

**The old shared key is read for its settings only, and is never shown or deleted.**
- Nothing in it records which workspace an answer came from, so it cannot be split.
- Showing it in every workspace would keep the leak, and moving it into the first workspace opened would put other projects' answers there.
- Deleting it would destroy data the user did not ask to remove.
- Its settings are read once, while `localCodeAssistant.form` is missing, so the user's chosen model survives the upgrade.

The storage logic is in `src/lib/state.ts`, behind a two-method interface, so unit tests run without VS Code.

## Alternatives considered

- **Keep one shared history and label each answer with its folder.** The other projects' answers would still be on screen.
- **Move the old history into the first workspace opened after the upgrade.** It would mix other projects' answers into that one.
- **Delete the old key.** Simple, but it removes data without asking. Clear history still empties the current workspace's history.
- **Fix it inside Phase 10.** Phase 10 already rewrites how runs are kept, but it is the largest webview change since Phase 5, and a separate fix is easier to review.

## Consequences

- Each workspace starts with an empty history after the upgrade. The old answers stay in VS Code's storage, unused.
- The chosen model and other settings carry over.
- Proposals still expire on reload. Keeping them is the rest of UX-3, in the proposed Phase 12.
- A later version may remove the old key, once a release note has said so.
