# ADR-0022: Refuse file text that has a NUL character

- Status: Accepted
- Date: 2026-12-26
- Phase: after 0.2.0 (`fix/nul-in-file-content`)
- Findings: `move-function` failed in every trial (ADR-0021)

## Context

**One task of the evaluation failed in every trial, for a reason of its own.** `move-function` asks the agent to move `slugify` from `app.py` into a new `text_utils.py` and import it in `app.py`. It failed 3 of 3 before ADR-0021's attempt, during it and after its revert. Every trial changed only `text_utils.py` and ran out of its 10 steps.

**The trace with seed 1 shows why.** The model read `app.py` and wrote the function into `text_utils.py`, but it wrote the regular expression `[^a-z0-9]+` as `[^\u0000-\u0100a-z0-9]+`:

- In the JSON action, `\u0000` decodes to a real NUL character. Python cannot parse a file that contains one.
- The check reported "text_utils.py line None: syntax error: source code string cannot contain null bytes". Python gives this error no line number, and the check printed the value as it was.
- Each later edit copied the same `\u0000` into `old_text` and `new_text`, so the file never parsed, and the model never reached `app.py`.
- In review mode, the broken file was still proposed to the user.

**The model saw the cause and could not get out of it.** One answer, after the steps ran out, said "the string contains null bytes (\u0000) which are not allowed in Python source code".

## Decision

**`write_file` and `edit_file` refuse text that has a NUL character** (`src/lca/tools/files.py`). Nothing is written or proposed, and the reply says why: "Error: 'text_utils.py' was not changed: the text has a NUL character (\u0000), which a text file cannot contain. Write it again without one, copying any code exactly as read_file showed it."

**A syntax error with no line number is reported without one** (`src/lca/tools/diagnostics.py`): "text_utils.py: syntax error: …", not "line None".

**Both act only when such text appears.** Every other reply is unchanged, so the other tasks send the model exactly the same requests as before.

## Evidence

**The tests reproduce the trace.** Before the fix, the new tests got the trace's replies: the file proposed, then "text_utils.py line None: syntax error: …". After it, `write_file` and `edit_file` refuse in both modes, and nothing is written or proposed.

**A full `make evals` on 2026-12-26, at commit `81c28d2`, with sleep blocked**, is the shipped report ([report](../evals/README.md)):

- **The other 11 tasks are unchanged, trial for trial.** Their 33 trials are identical to #38's report: results, steps, tokens, answers and answer checks. That was the criterion set before the change (roadmap decision log, 2026-12-26).
- 33 of 36 trials pass, and 31 of 34 answers are clean, as before. The median time is 50 s.
- **`move-function` still fails 3 of 3.**

**Why it still fails**, from the trace with seed 1:

1. The model writes the same `\u0000` regular expression, and the write is refused.
2. It edits `text_utils.py`, which was never created, with the same text, and is refused again.
3. It writes the file a third time without the NUL character, but with another wrong regular expression, `[a-z0-9]+`, and without the last `)` of `print(slugify("Hello, World!"))`. The check reports the syntax error and quotes the line.
4. Its last two edits replace the text with the same text, so nothing changes, until its steps run out. It never edits `app.py`.

The trial with seed 3 took the same 10 actions. The one with seed 2 was refused 3 times and proposed nothing. Its answer says that the file "contains a NUL character" and shows the code, still with a wrong regular expression.

**So the refusal does what it should, and no more.** No file with a NUL character is proposed, and the model is told why. But the model cannot copy the function accurately, and in two trials it proposes a `text_utils.py` with a syntax error instead.

## Alternatives considered

- **Forbid the escape in the grammar.** The constrained JSON (ADR-0002) fixes the shape of each action, not which characters a string holds. A pattern on every string field would depend on how Ollama turns a JSON schema into a grammar, and would make the schema harder to read. The refusal is one line of Python, and a test pins it.
- **Remove the NUL character and write the rest.** The agent would then change the model's code without saying so. The model's regular expression was wrong in other ways too: `[^\u0000-\u0100a-z0-9]+` matches no character of "hello, world!", so `slugify` would return it unchanged instead of "hello-world".
- **Only fix "line None".** The model was already told that the file had null bytes, and it kept copying them. A broken file would also still reach the user as a proposal.

## Consequences

- **A file with a NUL character is never written or proposed through the agent.** A text file has no use for one. The tools never wrote binary files.
- **The check of Python code no longer says "line None"** for an error without a line number.
- **`move-function` still fails.** The refusal stops the NUL character, not the copying mistake that produced it. With or without the character, qwen3:4b does not copy the function accurately, and two trials propose a `text_utils.py` with a syntax error. The task stays in the evaluation as a measure of that. Whether to try more, such as refusing an edit that changes nothing, is decided separately.
