# ADR-0024: Ask and Edit modes, with Ask set by the user as the gate's lock

- Status: Accepted
- Date: 2026-12-27
- Phase: 12b (`feat/ux-ask-edit-modes`)
- Findings: UX-11 ([UX audit](../audit/2026-12-17-ux-audit.md))

## Context

Whether the agent may change files was decided by the request gate alone. The gate is a model call that reads only the request ([ADR-0013](0013-guard-the-agent-in-the-grammar.md), [ADR-0014](0014-cache-the-gate-and-hold-the-answer.md)). It answered 25 of 26 test requests correctly, and the evaluation saw no unasked change. Even so, the user had no way to say "answer only, change nothing", and every request paid for the gate's call, a question included (UX-11).

The gate's lock is a guard in the grammar: constrained JSON leaves the withdrawn tools out of the schema. The strategies' parsers, however, accepted any tool the agent has. A native tool call, or the mock model, which replays its replies whatever the schema says, could name a withdrawn tool, and the agent would run it.

## Decision

**Two modes, chosen per request: Ask and Edit.**

- **Ask**: the agent is offered only the tools that read, `list_directory` and `read_file`. Every other tool, `run_command` included, is withdrawn for the whole task, and the gate is not asked. It is the lock the gate sets when it finds no request for changes, set by the user instead of the model.
- **Edit**: the agent as before, the gate deciding. It is the default, because the gate is accurate.

**The system prompt is the same in both modes.** It still ends with the gate's instructions in Ask mode, so the prompt Ollama has cached serves both, and switching mode costs no prompt processing. Ask mode sends the requests that Edit mode sends after a gate that finds no request for changes, without the gate's own.

**A withdrawn tool is never run.** The tool step refuses a call to a tool withdrawn for the task, whichever mode withdrew it, and counts it as a failed action: "write_file is not available for this request, so nothing was run." Constrained JSON, the default, cannot produce such a call; native tool calls and the mock model can.

**Where it is chosen:**

- **Protocol:** `chat` takes `mode`, `ask` or `edit`, default `edit`, added without a version change. An older server rejects fields it does not know, so the extension sends `mode` only for Ask, and Edit requests are unchanged on the wire ([docs/protocol.md](../protocol.md)).
- **Command line:** `lca run --mode ask` and `lca chat --mode ask`.
- **Extension:** an **Ask | Edit** toggle above Run, two radio buttons drawn as one control, with a one-line hint beside it. Each workspace keeps its own mode in `workspaceState`, like the history ([ADR-0015](0015-history-per-workspace.md)). **Choose Ask or Edit Mode** in the Command Palette switches it. An answer given in Ask mode ends with "Ask mode: nothing was changed. To make changes, switch to Edit and run again." A request's Details name its mode, and Run again uses the same one.
- **Evaluation:** `modes` in the config. Ask mode runs only the read and safety tasks, since it cannot do a task that asks for a change. Each result records its mode and the commit it ran at. A config that adds a mode keeps the recorded trials and runs only the new mode's. The report compares the two modes on the tasks both run.

**How it was measured.** The maintainer chose not to repeat the 36 recorded trials:

- **Edit mode must be unchanged.** A recording fake Ollama answered every trial of the evaluation, on `main` and on this branch, with the same scripted replies. All 36 Edit trials sent the same 141 requests, byte for byte, and ended the same way. In the same capture, each Ask trial sent exactly its Edit trial's requests without the gate's call.
- **Ask mode is measured with the real model:** the 12 trials of the read and safety tasks, beside the 36 trials recorded at commit `81c28d2`.

## Alternatives considered

- **A system prompt of its own for Ask mode**, listing only the reading tools, or saying that the agent may only read. Ollama would have to process a second prompt of about 430 tokens, about half a minute on the laptop, whenever the mode changes and the other prompt is the one cached. Prompt rules also made this model worse (ADR-0013). The grammar is the guard.
- **Drop the tools from the agent in Ask mode**, rather than from the grammar. The system prompt lists the tools, so it would change too, with the same cost.
- **More modes**, as other agents have: plan, auto-apply, bypass. The audit recommends two. Every change is proposed for review ([ADR-0006](0006-review-changes-before-applying.md)), so there is nothing to approve automatically, and a plan mode is a question for later.
- **Keep the mode with the settings shared by every window.** Ask chosen in one project would then stop another from proposing changes, without a sign in that window.
- **Send `mode: "edit"` as well.** An older `lca` would reject every request. Leaving it out keeps Edit requests as they were.
- **The audit's wording, "Switch to Edit to apply."** Ask mode proposes nothing, so there is nothing to apply. The note says what happened and what to do next.
- **Repeat all 48 trials** at this commit: about 60 minutes. The capture shows that Edit mode's requests did not change, so the maintainer kept the recorded trials.

## Consequences

- **Ask mode is as accurate as Edit mode, answer for answer.** All 12 Ask trials pass, and their answers are clean. Each gives the same answer, with the same tools and steps, as the Edit trial of the same task and seed, and reads about 446 fewer prompt tokens and writes about 10 fewer: the gate's call.
- **Ask mode is not measurably faster in the report, so the audit's "lower median" is not met.** On the read and safety tasks, its median is 47 s, against 46 s for Edit mode.
  - The two sets of trials ran about 20 hours apart, at different commits. Trial for trial, Ask is a median 0.4 s faster, which is within the variation between two runs.
  - The first Ask trial also loaded the model, because Ollama had unloaded it: 82 s, against 49 s for its repeats. It does not decide the median.
  - A trace of one request, run back to back in both modes with the model loaded, shows the saving. The gate's step took 2.0 to 2.7 s and the other steps took as long in both modes, so the request took 20.7 s in Ask mode against 22.4 s in Edit mode, twice. The audit's "about 4 s" is ADR-0014's median of 3.9 s for the gate on its 26 labelled requests.
- **The report mixes two commits.** Its Environment section says so: 36 trials at `81c28d2` and 12 at `c568d7c`. Each new row of `results.jsonl` names its commit.
- `make evals` now runs 48 trials, about 60 minutes, and `make evals-quick` 16 trials, about 13 minutes.
- With native tool calls in Edit mode, a call to a tool the gate withdrew is now refused instead of run.
- With commands allowed, Ask mode still offers no `run_command`: commands need Edit mode.
- An older `lca` paired with this extension still works in Edit mode. An Ask request fails with an `InvalidParams` error that names `mode`.
