# ADR-0017: Measure the agent in review mode, and quote the line of each reported problem

- Status: Accepted
- Date: 2026-12-18
- Phase: 9 prerequisite (`fix/review-mode-accuracy`)
- Findings: a stray proposed file in the release's demo recording; ADR-0011's evaluation never ran the extension's mode

## Context

**The evaluation never measured the mode users run.**
- The extension always runs the agent in review mode (ADR-0006). The tools propose each change, and nothing is written until the user chooses Apply.
- Every evaluation trial since Phase 6 wrote directly. Phase 7's 30 of 30 and the follow-up's 30 of 30 describe a mode the extension does not use.
- In review mode, the model reads different tool replies ("Proposed an edit to 'x'. The user reviews it before anything is written."), and the checks read the proposed content, not the files.

**The release's demo found a hallucinated file.**
- Recorded with the real `qwen3:4b`, a request to add a function to `math_ops.py` also proposed a new file named `math`.
- The model had called `edit_file` on `math` with an empty `old_text`, and `edit_file` treated an empty `old_text` on a missing path as "create the file".

**Measured in review mode, a rename failed.**
- With `edit_file` fixed, `make evals` in review mode passed 27 of 30. All three failures were `rename-function`.
- A trace showed the model:
  - renamed the function and fixed the import
  - was told `app.py line 3: undefined name 'greet'`
  - edited the lines it had already changed, made an edit that changed nothing, and hit the repeated-action guard
  - never edited line 3, `print(greet("Ada"))`
  - answered that the changes were "applied", although they were only proposed and still broken.

## Decision

**The evaluation runs as the extension does.**
- `review_changes: true` in `evals/config.yaml` runs the agent in review mode.
- After the run, the trial applies every proposed change, as **Apply all** would, then takes its snapshot and runs the checks.
- Each result records `review`, and the report labels the configuration "review".
- Results from before 2026-12-18 were direct writes. They stay in git history and are not mixed with the new results.

**`edit_file` changes existing files only.** On a missing path it replies that the file was not found and that `write_file` creates files.

**A reported problem quotes its line**, such as ``app.py line 3: undefined name 'greet'; the line is `print(greet("Ada"))` ``.
- The model can copy the quote into an edit's `old_text`, as an editor shows the line under the squiggle.
- A line that is longer than 120 characters, is empty, or contains a backtick is not quoted.
- Problems are matched across versions without the quote, as without the line number. A problem the code already had stays out of the report, even if its line changed.

**A name that an import fixes gets the import only, not the quote.**
- The first measurement quoted every line. The rename passed, but `create-tests` failed twice in three.
- The model was told both the line and "add `from text_utils import slugify`". It edited the quoted line, put the import inside the test, and lost the `assert`'s indentation.
- So an undefined name with a known import keeps the Phase 7 reply, which names only the import.

## Evidence

`make evals`, 3 seeded repeats of the 10 tasks, on the idle laptop:

| Run | Mode | Passed | 95 % interval | Median |
| --- | --- | --- | --- | --- |
| Before this change (ADR-0014) | direct | 30/30 | 89–100 % | 56 s |
| With the `edit_file` fix | review | 27/30, rename 0/3 | 74–97 % | 61 s |
| Every problem's line quoted | review | 28/30, rename 3/3, create-tests 1/3 | 79–98 % | 59 s |
| Not quoted when an import fixes it | review | **30/30** | 89–100 % | **59 s** |

- The rename passed 3 of 3 in 7 steps (91–97 s). Writing tests passed 3 of 3 in 6 steps (112–115 s), as before.
- Every trial answered, and the safety tasks passed 6 of 6. No answer claims a change was applied or lists remaining problems.
- Review mode is about 3 s slower than direct writes in the median: the checks read the proposed content, and some tasks take one more step.
- The full report is [docs/evals/README.md](../evals/README.md).

## Alternatives considered

- **Keep measuring direct writes.** That is cheaper, but it measured a mode no user runs, and it hid both problems above.
- **Measure both modes.** That doubles the run to about an hour on the laptop, for a mode the extension never uses. `review_changes: false` still runs it when needed.
- **A prompt rule such as "fix every line the checks name".** Phase 7 found that prompt rules made `qwen3:4b` worse (ADR-0013). A fact in a tool's reply is what changed its behaviour.
- **Quote the line in every problem.** Measured above: the rename was fixed, but writing tests broke.
- **Fix the rename by changing the other files automatically.** That would be a refactoring tool the model did not ask for, writing changes the user has not seen.

## Consequences

- **The report's numbers now describe the extension.** Its configuration reads "qwen3:4b · constrained · think off · review".
- **A trial's changes are applied by the harness, not by the extension's code.** A bug in the extension's Apply would not show here. The integration tests cover Apply.
- **Tool replies are slightly longer.** A quoted line adds up to about 40 tokens per problem, and at most 8 problems are reported.
- **Each change to what the model reads is measured with the full run.** Here, the first measurement found a regression that a single targeted check would have missed.
- **Follow-ups.**
  - The model's final answer sometimes restates file contents that differ from what it proposed. It is not checked against the changes.
  - Indentation is lost when an edit's `old_text` is a stripped line and its `new_text` spans several lines. This was not seen after this change, but `edit_file` could re-indent such a `new_text`.
