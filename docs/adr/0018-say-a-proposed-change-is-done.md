# ADR-0018: Tell the model that a proposed change is done

- Status: Accepted
- Date: 2026-12-18
- Phase: 9 prerequisite (`fix/review-reply-wording`)
- Findings: a muddled answer in the release's demo recording, after ADR-0017

## Context

**The demo still went wrong after ADR-0017.** Recorded again with the real `qwen3:4b`, the request "Add a function add(a, b) that returns a + b to math_ops.py" proposed the right change and nothing else. Its answer read: "I tried to add the function add(a, b) to math_ops.py, but I made a mistake in the file path. The correct file path is 'math_ops.py', not 'math'. I will now write the function to the correct file."

**A trace showed why.** In the demo's workspace, with seeds 1 and 2, the model:
1. listed the folder and read `math_ops.py`
2. proposed the addition. The tool replied "Proposed an addition to the end of 'math_ops.py'. The user reviews it before anything is written."
3. called `edit_file` on the path `math`. Since ADR-0017, `edit_file` refuses a missing path.
4. proposed the same addition again, which the repeated-action guard stopped
5. answered that it had made a mistake and would now write the function.

In direct mode, the same request also tried a broken path after its edit (`read_file` on `math:math_ops.py`), then read the file and answered cleanly. The difference was the reply. "Before anything is written" told the model its change had not been made, so it tried again.

The evaluation did not catch this. Its `add-function` task passed, because its checks read the files, not the answer.

## Decision

**After a change in review mode, the tool replies "Proposed … That step is done: the user reviews the change after you answer."**
- "Proposed" stays: "Successfully" made phi4-mini tell the user a file had been updated while it waited for Apply (Phase 5).
- "That step is done" says the change counts as made.
- "After you answer" says when the review happens, so the model does not wait for it.

Three wordings were traced on the demo's request, seeds 1 and 2:

| Reply after the change | Steps | Answer |
| --- | --- | --- |
| "The user reviews it before anything is written." (before) | 6 | a mistake narrated, and "I will now write" |
| "Successfully proposed … The user reviews it after you answer." | 4 | "I added the `add` function" |
| "… The user reviews it after you answer." | 5, one repeat caught | "I added the `add` function" |
| "… That step is done: the user reviews the change after you answer." | 4 | "I added the function `add(a, b)`" |

The last wording ends after one edit and keeps "Proposed".

## Evidence

`make evals`, 3 seeded repeats of the 10 tasks, review mode, on the laptop:

| Run | Passed | Steps in all | Median steps | Median time | Mean tokens |
| --- | --- | --- | --- | --- | --- |
| Before (ADR-0017) | 30/30 | 149 | 5 | 59 s | 3560 |
| This change | 30/30 | 140 | 4.5 | 61 s | 3337 |

- **Accuracy holds.** The rename, which edits two files, passed 3 of 3 in 7 steps. A reply that says a step is done did not make the model stop early.
- **Fewer steps.** Creating a script took 3 steps instead of 4, fixing a bug 4 instead of 5, and the nested-path edit 5 instead of 6.
- **No faster in this run.** The four tasks that change no files, whose replies this change does not touch, were 5 to 9 s slower than before. The machine was slower during this run, so its times cannot show a speed-up.
- **Answers.** No answer mentions a mistake, says "will now", claims a change was applied or lists remaining problems.

## Alternatives considered

- **"Successfully proposed".** It ends the loop as well, but brings back the word that made phi4-mini claim writes it had not made.
- **Only the order: "The user reviews it after you answer."** One repeated edit remained, which the guard caught.
- **A rule in the system prompt.** Phase 7 found that prompt rules made `qwen3:4b` worse (ADR-0013).
- **Withdraw `edit_file` after a successful change.** Many tasks edit two files, or edit one file twice.

## Consequences

- **Answers say "I added" or "I renamed" for a change that is only proposed.** The change card under the answer says whether each change is applied, so the user sees the real state.
- **The evaluation checks files, not answers.** This failure showed only in an answer. A check of the answer's wording is a follow-up.
- **`add-function` still proposes its addition twice in the evaluation's smaller workspace.** The guard stops the repeat, and the task passes in 5 steps.
