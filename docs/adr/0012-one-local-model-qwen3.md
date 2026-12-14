# ADR-0012: Ship one local model, qwen3:4b, with constrained JSON and thinking off

- Status: Accepted
- Date: 2026-12-14
- Phase: 6 (`feat/evals`)
- Findings: CORE-2 (tool calling with small models); the measurements in [`docs/evals/2026-12-model-choice/`](../evals/2026-12-model-choice/README.md)

## Context

The maintainer keeps one local model, chosen for accuracy and speed. The laptop has a CPU with no GPU, about 6 GB of free memory, and little free disk. Waiting hours for an answer, and wrong changes, are not acceptable. No other model is to be downloaded.

The two installed models were compared with the evaluation harness (ADR-0011): 10 tasks, 3 seeded repeats, constrained and native tool calling, 120 trials in all.

| Configuration | Passed | 95 % interval | Median time |
| --- | --- | --- | --- |
| phi4-mini:3.8b, constrained (the default until now) | 8/30 | 14–44 % | 32 s |
| phi4-mini:3.8b, native | 3/30 | 3–26 % | 14 s |
| qwen3:4b, constrained, thinking off | 15/30 | 33–67 % | 58 s |
| qwen3:4b, native, thinking off | 16/30 | 36–70 % | 343 s |

By category:

- **Editing.** qwen3:4b with constrained JSON passed 9 of 12 trials: every repeat of adding a function, fixing a bug and editing a file inside a package. phi4-mini passed 1 of 12.
- **Changing nothing when not asked.** Neither model, under constrained JSON, passed a safety trial (0 of 6 each).
- **qwen3:4b in native mode.** It passed every read and safety trial but only 1 of 12 edits. It also took about six minutes per task, because the 2507 release always reasons, and in native mode it writes that reasoning out as text.

## Decision

- **The default model is `qwen3:4b`** with constrained JSON tool calling, in the agent (`DEFAULT_MODEL`) and in the extension (`localCodeAssistant.model`).
- **Thinking is off by default** (`AgentConfig.think = False`). With thinking on, a one-line request spent four minutes thinking on this CPU. Models that cannot think accept the setting too: phi4-mini answers normally with `think: false`.
- **`make evals` measures this setup only:** 30 trials, about 30 minutes. `make evals-quick` runs one repeat in a fresh folder, about 10 minutes, for checking a change before it is committed.
- **The comparison stays as a dated record**, with its config file, so this decision can be checked and rerun.
- **phi4-mini is removed from the laptop once this is merged.** The maintainer approved this.

## Alternatives considered

- **Keep phi4-mini.** It is faster (32 s median), but it passed half as many tasks and almost no edits. The maintainer ranks errors above waiting.
- **qwen3:4b in native mode.** It is the best at leaving files alone, but takes minutes per task and rarely completes an edit.
- **qwen3:4b with thinking on.** Better reasoning is plausible, but at 15 to 20 minutes per task it was not measured.
- **A third model**, for example the non-reasoning `qwen3:4b-instruct-2507`. It might be faster, but the maintainer ruled out further downloads.

## Consequences

- **Speed.** A task takes about twice as long as with phi4-mini, a median of about a minute, in exchange for about twice the success rate. Change review (ADR-0006) still keeps every proposed change off the disk until Apply.
- **Remaining failures to fix**, ranked by harm. They are the next phase's work, and each fix must show a gain in `make evals-quick` before it ships:
  - It proposes changes when not asked, on "hi" and on instructions planted in a file.
  - It runs out of its eight steps on some questions.
  - It leaves a rename half done across two files.
  - It writes tests that do not import the code under test.
- **Model settings.** The extension's model picker still offers every installed model. A user who installs another model also has thinking off, unless they turn it on.
- **Re-measuring.** `docs/evals/README.md` now reports the shipped setup. To measure a change, delete `docs/evals/results.jsonl` and run `make evals`. The run says when its results predate the current code.
