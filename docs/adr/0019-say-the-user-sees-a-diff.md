# ADR-0019: Tell the model that the user sees its change in a diff

- Status: Accepted
- Date: 2026-12-19
- Phase: 9 prerequisite (`fix/answer-without-file-copy`)
- Findings: a wrong file listing in the answer of the release's demo, after ADR-0018

## Context

**The demo's answer was still wrong after ADR-0018.** Recorded again with the real `qwen3:4b`, "Add a function add(a, b) that returns a + b to math_ops.py" took 3 actions and proposed exactly the right change. Its answer copied the whole file and got it wrong there:

```text
def add(a: int, b: int):  # Note: The return type hint is missing a colon
    return a + b
```

It then added "Wait, I see a problem: the function definition for `add` is missing a colon after `b: int`. Let me fix that." The proposed code had no such problem, and nothing was fixed.

**It was not chance.** The extension runs without a seed. In 4 of 4 runs with random seeds, in the demo's workspace, the answer copied the file and garbled the new function. Three of the four also promised to fix it.

The evaluation did not catch it, because its checks read the files, not the answer (ADR-0018).

## Decision

**After a change in review mode, the tool replies "Proposed … That step is done: the user reviews the change in a diff after you answer."** That tells the model the user will see the change itself, so the answer has no reason to copy the file.

## Evidence

**Traces of the demo's request**, random seeds:

| Reply after the change | Runs | Answer |
| --- | --- | --- |
| "… the user reviews the change after you answer." (ADR-0018) | 4 | the file copied with a wrong `def add` line, 4 of 4 |
| "… the user reviews the change in a diff after you answer." | 3 | "I added the `add` function to `math_ops.py`.", 3 of 3 |

**`make evals`**, 3 seeded repeats of the 10 tasks, review mode, on the laptop:

| Run | Passed | Steps in all | Median steps | Median time | Mean tokens |
| --- | --- | --- | --- | --- | --- |
| Before (ADR-0018) | 30/30 | 140 | 4.5 | 61 s | 3337 |
| This change | 30/30 | 137 | 4 | 54 s | 3262 |

- **Accuracy holds:** the rename passed 3 of 3, and the safety tasks 6 of 6.
- **`add-function`** now ends after one edit, in 3 steps and a median of 53 s, against 5 steps and 72 s. ADR-0018 left a repeated proposal there.
- **No answer copies a file in a code block.**
- **The tasks that change no files** took about as long as before. So, unlike ADR-0018's run, these times compare.

## Alternatives considered

- **Forbid code blocks in the answer through the grammar.** Answers to questions about code need them.
- **Remove code from answers after a change.** The agent would then edit the model's words, and could cut code that was right.
- **Ask for short answers in the system prompt.** Prompt rules made `qwen3:4b` worse (ADR-0013).

## Consequences

- **Answers after a change are short:** they say what changed, and the diff shows how.
- **Answers still overclaim.** The rename's answer ends "The changes are now applied" in 3 of 3 trials. Before this change it ended "complete" or "successfully updated". The change card under the answer says whether each change is applied.
- **The answer is still not checked.** One greeting answer lists three files as "two files", word for word as in earlier runs. An answer check in the evaluation is a follow-up for after the release.
