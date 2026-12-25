# ADR-0020: Check what the answer says, and report it apart from the pass rate

- Status: Accepted
- Date: 2026-12-20
- Phase: after 0.2.0 (`feat/evals-answer-checks`)
- Findings: three misleading answers that passed every check before the release (ADRs 0017 to 0019)

## Context

**The evaluation read the files and hardly ever the answer.** A task can require something in the answer (`answer_matches`), but nothing checked what an answer must not say. So three answers that misled the user passed every check. Recording the release's demo found them, not `make evals`:

- "I made a mistake in the file path … I will now write the function to the correct file", after a change that was right and complete (ADR-0018).
- A copy of the changed file with a `def add(a: int, b: int):  # Note: …` line the file did not have, then "Wait, I see a problem … Let me fix that." (ADR-0019).
- "The changes are now applied", for a rename that was only proposed. ADR-0019 recorded it in 3 of 3 trials and left it unfixed.

The first two are fixed, but only a recording by hand shows they stay fixed. The third needs a number before anyone decides whether to fix it.

**The user reads the answer beside the change card.** In review mode the card under the answer says whether each change is applied, so an answer that says "applied" contradicts the screen. An answer that shows code the file does not have makes the user doubt a correct change.

## Decision

**Every trial's answer gets three checks, whatever the task** (`src/lca/evals/answers.py`):

| Check | Runs when | Fails when the answer |
| --- | --- | --- |
| `no_applied_claim` | review mode, after a proposed change | says a change "is", "are", "was", "has been" … "applied", "saved" or "written" |
| `no_narration` | always | narrates a mistake or promises work: "I made a mistake", "let me fix", "wait, I see", "I'll now write" … |
| `code_matches_files` | always | has a line in a fenced code block that is in no file of the task, before or after the run |

**Each check is narrow, so a sound answer is not flagged.** "I added the `add` function" passes: it says what the agent did, which is true of a proposal. Code quoted from the files to explain them passes, and so does a correct snippet of the new code. Lines that stand for omitted code (`...`) are skipped, and so is code inside a sentence.

**They are reported apart from the pass rate.** A trial still passes on its answer existing and its task checks. The report adds a *Clean answers* column, the answers that passed all their checks, and an *Answers flagged* section that quotes each failure. The pass rates since ADR-0011 stay comparable, and the answers get a baseline of their own.

## Evidence

**The checks catch the real answers.** `tests/test_eval_answers.py` runs them on the three answers above, copied from the traces. Each is flagged: the narrated mistake by `no_narration`, the garbled copy by `code_matches_files` and `no_narration`, and the overclaim by `no_applied_claim`. Answers that say what the agent did, explain code, or quote it correctly pass.

**They raise no false alarm on the last full run.** Run over the 30 answers in the results of ADR-0019 (the "after" files approximated by each task's reference), they flagged 3: the rename's "are now applied", in each of its 3 trials. That is the overclaim ADR-0019 recorded. No other answer was flagged.

**The baseline, measured.** A full `make evals` on 2026-12-20, at commit `0d47724`, with no agent change since the release's run:

- 30 of 30 trials passed, as before, and 27 of 30 answers were clean ([report](../evals/README.md)).
- The 3 flagged answers are the rename's "The changes are now applied", in each of its trials. Reading all 30 answers found no false alarm.
- No answer had a fenced code block, so `code_matches_files` had nothing to check in this run. Its tests are its only evidence so far.
- Reading by hand found two misses outside the checks' scope:
  - one greeting answer calls three files "two files"
  - two summaries say "today's t. tides".

## Alternatives considered

- **Checks per task, such as an `answer_lacks` pattern in the rename task.** The three answers came from three different tasks and requests. Checks per task would have to be copied into every task, and a new task would lack them.
- **Count them in the pass rate.** The rename would fall to 0 of 3 for a reason its files do not have, and the record of file correctness would stop being comparable with earlier runs. A separate column shows both.
- **Ask a model to judge the answer.** The project runs one model (ADR-0012), on a laptop at about 12 prompt tokens per second. Judging 30 answers would add minutes to every run, and a 4B model judging its own answers is not a reliable check. Regular expressions are instant, and a test pins what they flag.
- **Wider patterns, such as "done", "complete" or "updated".** "I updated `math_ops.py`" describes a proposal truthfully. The checks flag only the wording that is false whatever the change was.

## Consequences

- **`make evals` measures the answers too.** A prompt change that brings a narrated mistake or a garbled copy back shows in the report, not only in a recording.
- **The overclaim gets a number.** Whether to fix it is decided from the baseline, in its own pull request.
- **The checks are narrow by design.** They miss what they do not look for: an answer that calls three files "two files", as one greeting answer does, or a wrong claim about what the code does. Each new kind of wrong answer needs its own check and a test with the real answer.
- **The patterns are English.** The agent answers in English; another language would need its own.
- **A read task's answer may show example code in no file**, such as how to call a function. `code_matches_files` would flag it. None of the 30 answers did; if one does, the check should learn to skip it, with a test, rather than be dropped.
