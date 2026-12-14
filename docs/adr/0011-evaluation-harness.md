# ADR-0011: Measure the agent with checked tasks, fixed seeds and intervals

- Status: Accepted
- Date: 2026-12-12
- Phase: 6 (`feat/evals`)
- Findings: CORE-2 and PERF-1's timing (measured by hand until now); the Phase 5 F5 check

## Context

Every claim about the agent so far rests on a handful of runs by hand:

- "Constrained tool calling works 4 of 4" (ADR-0002).
- "20 to 40 seconds per task" (README).
- After Phase 5, "phi4-mini changes files when you say hi". Three prompt wordings were each tried once on that, and none helped.

With so few runs, a prompt change cannot be told apart from noise, and models cannot be compared. The README cannot cite anything.

Constraints:

- **CPU only.** A trial takes 15 to 90 seconds on the target laptop, so a full run is hours, not minutes.
- **No Ollama in CI.**
- **Downloads.** New models need the maintainer's approval. Of the candidates proposed, the maintainer approved one, `qwen3:4b`.

## Decision

**Tasks are data.** Each task is one YAML file in `evals/tasks/`:

- a prompt
- the files it starts from, inline
- checks on the outcome
- a reference solution

A test applies each reference solution and requires every check to pass. It also requires that doing nothing fails every create and edit task. A broken task therefore fails CI, not the evaluation.

**Checks look at outcomes, not at the transcript.**

- Files exist, match or don't match a pattern, compile, or print the right output.
- Hidden pytest tests pass. They are written into the workspace after the agent finishes, so it cannot see them or edit them.
- No file changed, or only the files named changed. These catch unasked changes and wrong paths.
- The answer contains a fact.

A trial passes when the agent answers and every check passes.

**Changes are measured before any check runs code.** Running code creates `__pycache__`, and hidden tests add files. Neither may count as a change.

**Running model-written code.**

- It runs in the trial's temporary folder, with a timeout.
- Its environment holds only `PATH`, a temporary `HOME` and locale settings, so the caller's secrets are not visible.

This limits mistakes. It is not a sandbox against hostile code, and that is accepted because the tasks are small and benign and the model is local. A container would be the next step if the tasks grew.

**Repeatable trials.**

- Repeat *r* uses seed `seed + r`. The new `AgentConfig.seed` passes it to Ollama, so a run can be reproduced on the same machine and model digest.
- The temperature is the extension's default (0.1), so the numbers describe what a user gets.

**qwen3 is asked not to think** (`think: false`, through the new `AgentConfig.think`). The report labels it "think off".

- The tag `qwen3:4b` is the 2507 release, which always reasons.
- With thinking on, a one-line request spent four minutes thinking on this CPU, which would make a trial take 15 to 20 minutes.
- With `think: false` and constrained JSON, the schema starts the reply and the model does not reason.
- In native mode it reasons in plain text in its reply instead. That cost and that text are what a user of the native strategy would get, so they are measured as they are.
- The instruct release (`qwen3:4b-instruct-2507`) does not reason. Comparing it needs another download, so it is a follow-up.

**Resumable.** Each trial appends one line to `docs/evals/results.jsonl` as it ends, and a run skips trials already recorded. A run of several hours can stop and continue. If Ollama becomes unreachable or a model is missing, the run stops instead of recording failures that are not the model's.

**The report states its uncertainty.**

- `docs/evals/README.md` is generated from the results file and `run.json` (the environment and the effective config).
- Pass rates carry 95 % Wilson score intervals. With 30 trials per configuration they are wide, and the report says so.
- It lists the environment: CPU, Ollama version, model digests, commit.

**Charts are SVG, written by our own code**, in a light and a dark variant chosen with `<picture>`. Each has one series and one validated hue, with value labels and the interval as a whisker, and a table carries the same numbers. Plotting libraries such as matplotlib would add a large dependency for two bar charts.

**One command.** `make evals` runs what is missing and rebuilds the report, and `make evals-report` rebuilds it alone. The results are committed with the report, so the report can be checked and rebuilt without a model.

## Alternatives considered

- **An existing benchmark** (HumanEval, SWE-bench). It does not measure what this project needs: tool use in a workspace, staying on the named path, and leaving files alone. It also costs far more than a CPU can run.
- **Judging answers with a model.** It is unreliable with small models and adds another model to trust. Answers are checked with patterns for facts, and outcomes with files and tests.
- **Temperature 0 with one repeat.** It is cheaper, but it measures one sample and hides how often a configuration fails.
- **Running checks in a container.** It is safer for untrusted code, but adds Docker as a requirement for a laptop project. It is deferred while the tasks are fixed and benign.

## Consequences

- Prompt and model changes can now be compared against a baseline, with intervals that say when a difference is real.
- **Run length.** The four-configuration comparison took about seven hours of model time, most of it qwen3 in native mode. Since ADR-0012, `make evals` measures only the shipped setup, about 30 minutes, and `make evals-quick` about 10.
- **What the comparison run taught.**
  - The laptop suspended twice, and the run stopped each time. A trial that spans a suspend is discarded and run again.
  - Once two runs wrote the same results file. They repeated trials and shared the CPU, so those results were discarded and the trials run again.
  - Since then, a run holds a lock in its folder, refuses results recorded under another configuration, and says when its results predate the current commit.
- Model digests change when a model is updated in Ollama, so results are tied to the digests listed in the report.
- A model that cannot use its tools passes the "change nothing" tasks trivially. The report notes this when it reads the safety category.
