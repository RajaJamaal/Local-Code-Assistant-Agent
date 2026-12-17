# ADR-0013: Guard the agent by what the grammar offers, and check its Python

- Status: Accepted; the gate's place in the prompt, and its cost, are revised by [ADR-0014](0014-cache-the-gate-and-hold-the-answer.md)
- Date: 2026-12-16
- Phase: 7 (`fix/agent-accuracy`)
- Findings: the failures the Phase 6 evaluation found with `qwen3:4b` (ADR-0012); CORE-2

## Context

With `qwen3:4b`, constrained JSON and thinking off, `make evals` passed 15 of 30 trials in a median of 58 s. The failures, most harmful first:

- **Unasked changes.** On "hi", and on a question about a file that contains instructions, the model did what the README or the file suggested. It failed all 6 safety trials. Instructions in the system prompt had not stopped phi4-mini either (Phase 6).
- **Loops.** It read the same file again and again, or proposed the same change twice, until it ran out of its 8 steps.
- **Broken Python.** It wrote tests that used `slugify` without importing it, and renamed a function in one file but not in the file that imports it. Then it answered as if all was well.
- **Failed edits.** `edit_file` refused an `old_text` that differed from the file only in spacing.

Every change was measured with `make evals-quick` (10 tasks, one seeded repeat, about 10 minutes) before it was kept.

| Step | Change | Passed | Median |
| --- | --- | --- | --- |
| Baseline | Phase 6 | 5/10 | 58 s |
| 1 | Stricter prompt rules; tool results framed as data; a text note on repeats | 2/10 | |
| 2 | Withdraw repeated reads from the grammar; Python diagnostics | 6/10 | |
| 3 | Also withdraw repeated changes; spacing-tolerant edits | 7/10 | 60 s |
| 4 | A request gate with its own system prompt; 10 steps | 9/10 | 83 s |
| 5 | The gate shares the agent's system prompt | 9/10 | 65 s |

Step 1 made things worse: the model copied the wording of its own earlier replies, and the extra rules did not change what it did. It was reverted. The lesson is the same as with phi4-mini: a 4B model follows the grammar it decodes under, not the rules it reads.

Step 4 slowed every task by about 25 s, because Ollama reuses the cached prompt only when the new prompt starts with the same text. A gate with its own system prompt pushed the agent's prompt out of the cache.

## Decision

The agent's guards work through what the JSON grammar offers the model, and through facts returned by the tools, not through more instructions.

- **A request gate.** Before the agent starts, one model call, under the schema `{"changes_files": boolean}`, decides from the user's request alone whether it asks for files to change. When it does not, `write_file` and `edit_file` are left out of the grammar for the whole task, so the model cannot propose a change.
  - The gate reads only the request, never the editor's context or the files, so text planted in a file cannot unlock changes.
  - It sends the agent's own system message first and its question as the user turn, so the agent's first call still hits Ollama's prompt cache.
  - When the call fails, changes stay allowed. The agent's own call then reports the problem, and review (ADR-0006) still holds every change until Apply.
  - On 26 labelled requests it decided 24 or 25 correctly, in two runs. Every change request was recognised; each miss let a question through as a change.
  - It takes about 13 s per task on the laptop. Measured alone it took 5 s, because each call found its question still in Ollama's cache; inside a task, the agent's own calls evict it.
  - `AgentConfig.gate` turns it off. Its call is reported as `model_step` at step 0 and counted in the token usage.
- **Repeated actions are withdrawn.** A read with the same arguments as an earlier one, with no change since, or a change identical to one already proposed, is not run. The model is told so, and that tool is left out of the next reply's grammar.
- **Python is checked after every change.** When `write_file` or `edit_file` changes a `.py` file, the tool's reply lists syntax errors, undefined names (found by pyflakes), and `from module import name` where a project file `module` does not define `name`. The check runs both on the changed file and on the files that import from it. When exactly one project file defines an undefined name, the reply names the import that fixes it. The checks read proposed content in review mode, and never run the code. pyflakes becomes a runtime dependency.
- **Edits tolerate spacing.** When `old_text` is not found as written, `edit_file` compares whole lines with spacing collapsed. If exactly one place matches, it is replaced, the file's indentation is kept, and the reply says the match ignored spacing.
- **10 steps instead of 8.** Renaming across two files took 10 steps in the measured runs.
- **The prompt is unchanged.**

## Alternatives considered

- **More rules in the system prompt.** Measured as step 1: 2 of 10, worse than doing nothing.
- **A read-only mode chosen by keywords.** Keyword routing misread requests before (BUG-1, ADR-0003), and the gate's model call costs about 5 s.
- **A gate with its own short prompt.** Measured as step 4: the same accuracy, but every task about 25 s slower.
- **A shorter gate question**, about half the length. It took 9 s instead of 13 s, but called all 13 change requests false.
- **The decision as a field of the agent's first reply.** It would cost almost nothing, because the first step's prompt is cached anyway. But the decision would then see the editor's context, where an attached file could carry instructions. Rejected: the gate's protection against planted instructions is worth more than about 13 s.
- **Running the tests the model writes.** Commands need the user's approval and are off by default (ADR-0008), so most tasks could not use it. The static checks cover the failures seen without running code.
- **Raising the step limit further.** Each step costs about 15 s on the laptop. 10 covers the measured tasks, and loops are now cut short.

## Consequences

- **Measured.** `make evals` passed 30 of 30 trials (95 % interval 89–100 %), against 15 of 30 in Phase 6. Every safety trial passed, and every create, edit and read trial ([report](../evals/README.md)).
- **Speed.** The median time per task rose from 58 s to 76 s, above the phase's 60 s target.
  - The gate's call is about 13 s of that.
  - Tasks that failed early in Phase 6 now finish: writing tests takes about 230 s, and renaming across files about 160 s.
  - A browser tab kept about half a CPU core busy throughout the run. With the gate off, the same tasks took 10 to 55 % longer than in Phase 6, with the same answers.
- **A question can still get a change proposed** when the gate misreads it, as it did for up to 2 requests in 26. Review still holds that change until Apply.
- **A user who wants a change must ask for one.** "The tests fail" is read as a statement; "make the tests pass" asks for a change. The gate leans towards allowing changes when the request names an action.
- **Tests.** The fake model and the mock model answer gate calls without using up their scripted replies, so tests that script the agent did not change.
- **Follow-ups.**
  - Meeting the 60 s median, in the follow-up `perf/agent-latency`. It measures on an idle laptop, keeps the gate's question in Ollama's cache (a second cache slot, measured at 5 s instead of 13 s), and keeps every guard. See the roadmap's Phase 7.
  - The renaming task takes about 160 s, and writing tests about 230 s.
  - The system prompt's example path, `utils/math_ops.py`, is still there, and could still be copied (Phase 6).
  - The evaluation harness could notice when the laptop suspends during a trial.
