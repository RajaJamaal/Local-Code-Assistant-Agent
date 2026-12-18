# ADR-0016: Show a run as a timeline, and keep every run in the history

- Status: Accepted
- Date: 2026-12-18
- Phase: 10 (`feat/ux-run-timeline`)
- Findings: UX-1, UX-2, UX-4 and UX-13, from the [UX audit](../audit/2026-12-17-ux-audit.md)

## Context

A request takes about a minute on the target laptop (a median of 56 s in the evaluation, up to 124 s). The sidebar was built for quick answers:

- **No clock and no current action (UX-2).** The live view was a growing list of lines such as "Step 2: the model replied in 7.3 s". Nothing changed between events, which can be many seconds apart, and a progress notification repeated the same lines.
- **A failed or stopped run left nothing behind (UX-1).** The live view was hidden, only answers were added to the history, and an error became a status line and a notification with no next step.
- **The live view was one `aria-live` region (UX-4).** A screen reader read every streamed fragment. The change rows had buttons named only "Apply" and "Reject".
- **Notifications repeated the sidebar (UX-13):** progress, the review offer and "Response copied".

The agent already sends a `chat/event` for each model step, tool call and tool result (docs/protocol.md). Telling failures apart needed their text matched, which breaks when a message is reworded.

## Decision

**The extension turns the events into a timeline** (`src/lib/timeline.ts`):
- one row per tool call, labelled the same way while running and afterwards ("Read math_ops.py", "Run python3 -m pytest -q")
- the tool result marks the row as failed, and its output (the 500 characters the agent sends) shows when the row is expanded
- a malformed reply and a shortened context are muted rows
- the model calls' timings and tokens go to a Details disclosure, not to rows

**The header shows "Working · 0:42 · Reading math_ops.py".**
- The clock runs in the webview from the run's start time, and updates one text node each second.
- The current action comes from the latest tool call, "Thinking" after a model step, and "Writing the answer" once text streams.
- Stop is a secondary button named "Stop the request", not red.

**Every run becomes a history entry**, whether it answered, failed or was stopped (`QueryResult.outcome`).
- Its rows are kept, collapsed, under "N actions".
- A failed or stopped run ends with a card: the error rendered as Markdown, and buttons for the next step (`src/lib/outcome.ts`). For example, **Check again** when Ollama is unreachable, **Choose a model** when it is missing, **Open setting** when Python cannot start, and **Run again** and **Edit prompt** after the step limit or Stop.
- The meta line shows the time, the duration and the number of steps; the model, settings, tokens and model calls move to Details.

**The agent says why a chat failed** with an optional `errorCode` on the chat result and a `code` on the failure event: `ollama_unreachable`, `model_missing`, `step_limit`, `tool_errors` or `stopped`. The field is additive, so the protocol version stays 1. Without a code (an older agent, or an error before the agent starts), the extension matches the text as before.

**Screen readers hear milestones only.** The live section is no longer a live region. One visually hidden `role="status"` element announces "Started", the current action at most every 5 seconds, and the outcome ("Answer ready: 2 changes proposed", "Failed: …", "Stopped"). Each entry is an article named after its prompt, and each row action names its file ("Apply math_ops.py").

**Notifications only when the sidebar is hidden.** While it is visible, progress uses VS Code's progress bar on the view (`withProgress` with `{ viewId }`), and the outcome card and change card replace the notifications. Copy confirms on its own button.

## Alternatives considered

- **Keep the line list and add a clock.** That would fix the silence, but not the lost failures or the screen-reader flood.
- **Render the timeline in the extension and post HTML on each event.** Rebuilding HTML for every event, and every second for the clock, is the re-render PERF-4 removed. The webview builds rows with `textContent` instead, from the same data the history renderer escapes.
- **New protocol messages for steps.** The existing events carry everything; only the failure code was missing, and it is one optional field.
- **Keep the progress notification while the view is visible.** VS Code's guidelines call progress notifications a last resort, and the view already shows the clock.

## Consequences

- A minute-long run shows what it is doing and for how long, and its record stays after it ends, whatever the outcome.
- History entries are larger: up to about 10 rows of at most 500 characters each, for at most 20 entries per workspace.
- Run again sends the same prompt, context entries and settings, but not the editor's current selection, which the entry does not record.
- The webview and the history renderer build the same row in two places (`media/webview.js` and `src/lib/html.ts`); tests cover both.
- The prompt and the agent's behaviour are unchanged, so the evaluation results stand. On 2026-12-18, `make evals-quick` passed 10 of 10 trials in a median of 59 s, against 56 s for the last full run. The gap is within run-to-run variation: the only agent change adds a field to a failure.
- Follow-ups from the audit, not done here: a "Focus Last Answer" command, a view badge while a run is hidden, and keeping commands in the transcript (UX-15, Phase 12).
