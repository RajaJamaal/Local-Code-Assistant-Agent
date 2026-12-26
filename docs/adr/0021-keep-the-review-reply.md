# ADR-0021: Keep the review reply, and leave the overclaim to the change card

- Status: Accepted
- Date: 2026-12-26
- Phase: after 0.2.0 (`fix/review-answer-overclaim`)
- Findings: the rename's "The changes are now applied", in 3 of 3 trials (ADRs 0019 and 0020)

## Context

**After a rename, the answer says the change is applied when it is only proposed.** The baseline of ADR-0020 flagged 3 of 30 answers, all of them the rename's "The changes are now applied". In review mode the change card under the answer says whether each change is applied, so the answer contradicts the screen.

**The traces show where the claim comes from.** With seeds 1 to 3, each rename takes 8 requests to the model:

1. It edits `greetings.py` first, so `app.py` imports a name that no longer exists. The tool's reply ends "Problems found; fix them before you answer: app.py line 1: imports greet from greetings, which does not define greet …".
2. It fixes the import, and the reply reports the call on line 3.
3. It fixes the call, and the reply reports no problem.

Each reply also says "That step is done: the user reviews the change in a diff after you answer" (ADR-0019). After fixing problems it was told to fix, the model reports the change as finished: "The changes are now applied."

**Two files alone do not cause it.** A new task, `add-parameter`, changes a function in `greet.py` and its caller in `main.py`. Before any change, its answers were clean in 3 of 3 trials.

**One attempt was agreed beforehand, with criteria set before it started** (decision log, 2026-12-25). The fix would be kept only if:

- every task that passed before still passes
- the rename's answers are clean in its 3 seeded trials and in 5 runs without a seed, as the extension runs
- the answers of the new tasks are clean
- no other answer is flagged
- on the 10 tasks of the baseline, the run takes no more steps in all (137) and its median is no more than 10 % slower (51 s).

If the attempt missed them, the change card would stay the record of the flaw.

## Decision

**The tool's reply after a proposed change stays as ADR-0019 set it:** "That step is done: the user reviews the change in a diff after you answer." The attempted wording missed two of the criteria, so it is reverted.

**The overclaim stays a known flaw.** The change card under the answer shows whether each change is applied. The evaluation's *Clean answers* column keeps counting the claim.

**The two new tasks stay in the evaluation**, which now has 12 tasks and 36 trials. `move-function` fails in every trial, for a reason unrelated to the overclaim (see below). It stays in the evaluation and gets a measured fix of its own.

## Evidence

**The attempt** (commit `a7b08f1`) changed the reply to "That step is done: after you answer, the user reviews the change in a diff and decides whether to apply it." Its full run is in the history at commit `c563ab8`.

| Criterion | Result |
| --- | --- |
| Every task that passed before still passes | Met: 30 of 30 on the 10 tasks, and `add-parameter` 3 of 3 |
| The rename is clean in 3 seeded trials | Met: 3 of 3 end "The changes are ready for review." |
| The rename is clean in 5 runs without a seed | Met by the check, 5 of 5. Four end "ready for review". One ends "All changes have been made and the code should now work", which the check passes but which still suggests the code is in place. |
| The new tasks' answers are clean | Met: 6 of 6 |
| No other answer is flagged | **Missed:** `fix-bug` now ends "The fix is applied." in 3 of 3 trials. Before, its answers said "The function now correctly calculates the arithmetic mean." |
| No more steps in all | **Missed:** 140 against 137. `add-function` made a second `edit_file` in each trial, with no tool error and the same final file. |
| Median no more than 10 % slower | Met: 49 s against 51 s |

**The claim moved instead of going away.** The rename's answers were clean, and the bug fix's answers took up the word "applied". The bug fix changes one file and has no problem round. A likely reading is that the reply now offered the word "apply" itself. That was not tested further, because only one attempt was agreed.

**It helped one task.** `add-parameter` took 7 steps in each trial instead of 9, and its answers no longer copied the new code. That task was not among the 10 the step criterion counts, and it does not outweigh a new claim in the bug fix.

**The run on the reverted code** is the shipped report: a full `make evals` on 2026-12-26, at commit `f540589` ([report](../evals/README.md)).

- **The 30 trials of the baseline's 10 tasks are identical to the baseline's:** the same results, steps (137), tokens and answers. The agent code is the same, and at fixed seeds the model gives the same output, so the attempt's differences came from its wording, not from chance. Only the times differ: a median of 48 s against 51 s.
- **33 of 36 trials pass, and 31 of 34 answers are clean.** The 3 flagged answers are the rename's "The changes are now applied", as in the baseline.
- **`add-parameter` passes 3 of 3**, in 9 steps per trial. Its answers copy the new code, correctly.
- **`move-function` fails 3 of 3**, at its 10-step limit, in a median of 311 s.
- **The laptop suspended for about 17 seconds** during one trial, `add-parameter`'s second. That trial was run again with suspend blocked, and gave the same steps, tokens and answer.

**`move-function` fails for a reason of its own.** Asked to move `slugify` into a new file, the model copies the function. In the trace with seed 1, it rewrites the regular expression `[^a-z0-9]+` as `[^\u0000-\u0100a-z0-9]+`. In the JSON action, `\u0000` decodes to a real NUL character, so the new file cannot be parsed. The diagnostic reads "text_utils.py line None: syntax error: source code string cannot contain null bytes":

- The line is `None` because Python reports no line number for this error, and the diagnostic prints the value as it is.
- The model's edits copy the same `\u0000`, so the file never parses. It never edits `app.py`.
- Every trial changed only `text_utils.py` and ran out of its 10 steps: 0 of 3 before the attempt, during it, and after the revert. Before the attempt and after the revert, the second trial gave an answer, and it names the cause: "the string contains null bytes (\u0000) which are not allowed in Python source code".

## Alternatives considered

- **Try a second wording, such as one without "apply".** One attempt was agreed, and each full run takes about 50 minutes on the laptop. The first attempt moved the claim to another task. A second wording tuned on the two flagged tasks could move it again, to a task the evaluation does not have.
- **Remove or rewrite the claim in the answer.** The agent would then edit the model's words. ADR-0019 rejected the same for code in answers.
- **Add a rule to the system prompt.** Prompt rules made `qwen3:4b` worse (ADR-0013).
- **Keep the new wording, since the rename is now clean.** The count of flagged answers stays at 3 of 30, and the run takes more steps. Nothing is gained, and the bug fix, the commonest kind of request, would start claiming instead.

## Consequences

- **The rename's answers still say "The changes are now applied."** The change card is the user's record of what is applied. Phase 12's change-set card (UX-5) makes that state harder to miss.
- **The evaluation is larger:** 12 tasks, 36 trials, about 50 minutes, of which `move-function`'s failing trials take about 18. Its pass rate falls from 30 of 30 to 33 of 36. The fall is `move-function`'s real failure, so it stays visible rather than leaving the task out.
- **`move-function` needs its own fix**, measured like this one. The diagnostic should say that the file contains a NUL character rather than "line None", and the write tool could refuse content with one. Which of these helps the model is for that pull request to measure.
- **Seeded runs say little about wording.** At temperature 0.1, the 3 seeds often give the same answer word for word: `add-function`'s 3 trials had the same tokens in both runs. A change to the wording of a reply should also be traced without a seed, as here.
