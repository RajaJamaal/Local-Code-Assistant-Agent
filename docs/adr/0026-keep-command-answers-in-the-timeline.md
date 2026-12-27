# ADR-0026: Keep the command dialog modal, and record each answer in the run's timeline

- Status: Accepted
- Date: 2026-12-27
- Phase: 12c (`feat/ux-command-transcript`)
- Findings: UX-15

## Context

With `allowCommands` on, the agent can ask to run an allowlisted program. A modal dialog shows the exact command and folder, and the command runs only if the user chooses **Run** ([ADR-0008](0008-run-commands-allowlist-approval.md)).

The UX audit found two gaps (UX-15):

- The dialog did not say which step asked for the command, or for which request.
- After the run, the history did not keep the answer.

Phase 10's timeline already had a row for each command, such as `Run git push`, with its output folded away ([ADR-0016](0016-show-a-run-as-a-timeline.md)). A refused command showed as **failed**, with the agent's error "Error: the user did not approve running ['git', 'push']." While the dialog was open, the header said "Running git push", although nothing ran.

The extension asked through one callback for the whole agent client. That callback knew the command and the folder, but not the request or the timeline.

## Decision

**The dialog stays modal and is still the only place a command is approved. Each request now asks through its own callback, so the dialog and the timeline know which request asked.** The maintainer approved this scope.

- **One callback per request.** `ChatHandlers.approve` asks in place of the client's `approve`. The extension's request runner passes one that knows the prompt and the timeline. The agent sends `tool_call` before `approval/requested`, so the waiting command is the timeline's latest row. The protocol does not change.
- **The dialog's text.** The command stays first. Below it comes "Requested at step 3 of "Run the tests"", then the folder and the warning.
  - The step is the agent's step, counted as the history counts steps.
  - The prompt is shown on one line, at most 60 characters. Control characters become spaces, so the prompt cannot break the text into lines or reorder it.
- **The header.** While the dialog is open, it says "Waiting for your approval to run git push". After Run, it says "Running git push".
- **The row.** It records `approval`, either `approved` or `refused`, and the history keeps it.
  - A refused command is not marked failed, and its row drops the agent's error, because the command never ran.
  - A command's output, the first 500 characters the agent sends, shows without a click. Other rows stay folded.
- **The history.** The summary of a request's folded actions names its commands, such as "4 actions, 1 command run" or "3 actions, 1 command refused".

## Alternatives considered

- **Approve inside the conversation, with Allow and Skip buttons in the sidebar**, as VS Code's own agent does. A stray Enter or click in the sidebar could approve a command. The sidebar is a web page, so a script injected into it could also send an approval. The extension checks every message the page sends (SEC-6), but a modal dialog is outside the page. The audit recommended keeping the modal.
- **Have the agent report the answer in its `tool_result` event.** That would need a protocol field and a Python change, and the extension already knows the answer because it asked.
- **Mark a command that exits with an error as failed.** The exit code reaches the extension only inside the text the agent writes for the model, such as "Command ['pytest'] failed (exit code 1):". Reading that text would tie the sidebar to its wording. The first line of the output, shown without a click, already says it.

## Consequences

- The answer is kept with the run, so a request in the history shows that a command ran or was refused without opening its actions.
- History saved by older versions has no answers. Its command rows show as before.
- If the agent gets its result before the user answers, as when a request is stopped while the dialog is open, the row keeps that result, and the later answer changes nothing.
- The integration tests run a real `git --version` through the mock agent, once with Run and once refused, in VS Code 1.85.0 and stable. They check the dialog's text and the saved row.
- The screenshots of the dialog in the UX audit, and of the timeline in docs/vscode.md, show the look before this change.
