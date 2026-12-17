# ADR-0014: Keep the request gate in the cached prompt, and hold back the answer while changed Python is broken

- Status: Accepted
- Date: 2026-12-16
- Phase: 7 follow-up (`perf/agent-latency`)
- Findings: Phase 7's missed 60 s median (ADR-0013); PERF-1

## Context

Phase 7 (ADR-0013) passed 30 of 30 evaluation trials in a median of 76 s per task, against a target of 60 s. The target was kept, and the work moved to this follow-up. The roadmap's decision log records that choice.

**The request gate cost about 13 s per task.**
- Ollama keeps one prompt in its cache (`n_seq_max = 1` on the laptop). It reuses the part of a new prompt that matches the cached one from the start.
- The gate sent its 110-token question in the user turn. Each task's agent calls pushed that question out of the cache, so the gate processed it again on every task.
- Measured back to back, the gate seemed to take 5 s, because each call found the previous call's question still cached.

**The machine was not the main cause.** On an idle laptop, `make evals-quick` passed 10 of 10 in a median of 70 s, against 76 s in the full run with a busy browser tab.

**The faster gate exposed a false "done".** With the gate's instructions moved into the system prompt, the quick run took 56 s but failed the rename task:
- The model renamed the function and fixed the import.
- The tool then told it "app.py line 3: undefined name 'greet'".
- It answered that the rename was done.

The Phase 7 checks reported problems, but nothing made the model act on them.

**The checks also reported problems that were already in a file before the task.** Their reply says "fix them before you answer", which invites changes the user did not ask for.

## Decision

**The gate's instructions end the agent's system prompt.**
- The gate's call sends only that system prompt and the user's request, under its JSON schema.
- The system prompt is the same on every request, so Ollama keeps it cached, and the server's warm-up caches it before the first request.
- Without editor context, the gate's prompt is exactly the prompt of the agent's first step, so Ollama processes it once for both.
- The instructions are included only when the gate runs: it is on, and tools that change files are offered.
- Gate calls are recognised by their reply format, since their messages match the first step's.

**The checks report only the problems the task introduced.**
- The file state keeps each changed file's original content, in both modes.
- A problem counts if it was not found in the files as they were before the task. Two problems are the same when only their line differs.
- Every Python file the task changed is checked, with the files that import from it, after each change.

**While such problems remain, the final answer is not offered.**
- Under constrained JSON, the final answer's branch leaves the grammar.
- It returns at the last step, so a task still ends with an answer.
- With native tool calls, the answer is plain text and cannot be withdrawn.

**An answer given while problems remain ends with them.** The agent appends "These problems remain in the changed code:" and the list, and streams it as part of the answer. The user sees the problems whatever the model claims.

## Evidence

`make evals-quick`, one seeded repeat of the 10 tasks, on the idle laptop:

| Run | Passed | Median |
| --- | --- | --- |
| Phase 7 as merged | 10/10 | 70 s |
| Gate instructions in the system prompt | 9/10, the rename answered falsely | 56 s |
| Also: the answer held back while problems remain | 10/10 | 57 s |

- **The gate's accuracy.** On the 26 labelled requests it decided 25 correctly in a median of 3.9 s. Before, it decided 24 or 25 correctly in about 13 s. Its one miss let a question through as a change, which review still catches.
- **Behaviour.** The model now often lists the folder first, which adds a step but no time overall. Asked "hi", it used to end with "I will now complete the tasks as requested", which it could not do. It now lists the README's example tasks and asks which one to do.
- **The full run.** `make evals` passed 30 of 30 trials (95 % interval 89–100 %) in a median of 56 s per task, against 30 of 30 in 76 s for Phase 7 ([report](../evals/README.md)).
  - Every task was faster. Writing tests took a median of 118 s instead of 228 s, renaming 88 s instead of 161 s, and the slowest trial 124 s.
  - The laptop suspended during one trial, when its lid was closed. That trial was deleted and run again.

## Alternatives considered

- **A second cache slot in Ollama** (`OLLAMA_NUM_PARALLEL=2`). It needs a change to the system service. And Ollama picks a slot by the longest shared prefix, so the agent's first step could still take over the gate's slot. Not needed now.
- **The decision as a field of the agent's first reply.** Rejected in Phase 7: the decision would see the editor's context.
- **A shorter gate question.** It called every change request false (ADR-0013).
- **Withdrawing the final answer whenever a check finds a problem.** A problem the user's code already had would hold back the answer until the model changed code nobody asked about. So only the task's own problems count.
- **Holding back the answer until the problems are gone, with no exception.** A problem the model cannot fix would then end the task at the step limit, with no answer. The last step offers the answer, and the appended list keeps it honest.

## Consequences

- **The system prompt is about 110 tokens longer.** That is processed once per warm-up, and leaves 110 fewer tokens of the 4,096-token window for the conversation.
- **A prompt change moved behaviour.** The quick run shows the model listing the folder first, and the full run is the check that nothing else regressed. Any later change to the system prompt is measured the same way.
- **The answer can list problems that remain.** The extension renders them as part of the answer.
- **Follow-ups.** A request that is only a greeting could skip reading files. That needs a third gate decision, and a misjudged question would then be answered without reading. Not done.
