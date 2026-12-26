"""The evaluation report: Markdown tables and SVG charts from the results file.

Everything in the report is computed from ``results.jsonl`` and
``environment.json``, so ``lca eval report`` rebuilds it without running a
model. Pass rates come with 95 % Wilson score intervals, because a few
dozen trials per configuration leave wide uncertainty that a bare
percentage hides.
"""

from __future__ import annotations

import json
import math
import statistics
from collections import Counter, defaultdict
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from lca.evals.charts import Bar, Mode, bar_chart
from lca.evals.runner import ASK_CATEGORIES, TrialResult
from lca.evals.tasks import CATEGORIES, Task

Z_95 = 1.959964


def wilson(passed: int, total: int, z: float = Z_95) -> tuple[float, float]:
    """The Wilson score interval for ``passed`` successes in ``total`` trials."""
    if total == 0:
        return (0.0, 1.0)
    p = passed / total
    denominator = 1 + z * z / total
    centre = (p + z * z / (2 * total)) / denominator
    margin = z * math.sqrt(p * (1 - p) / total + z * z / (4 * total * total)) / denominator
    return (max(0.0, centre - margin), min(1.0, centre + margin))


def configuration(result: TrialResult) -> str:
    """The label of a result's model, strategy and mode, as the report names it.

    Ask mode proposes nothing, so its label says "ask" instead of "review".
    """
    label = f"{result.model} · {result.strategy}"
    label += " · think off" if result.think is False else ""
    if result.mode == "ask":
        return label + " · ask"
    return label + (" · review" if result.review else "")


@dataclass(frozen=True)
class Summary:
    """One configuration's results over every task and repeat."""

    label: str
    trials: int
    passed: int
    answered: int
    median_seconds: float
    median_steps: float
    mean_tokens: float
    #: Answers with answer checks recorded, and those that passed them all (ADR-0020).
    answers_checked: int = 0
    answers_clean: int = 0

    @property
    def rate(self) -> float:
        """The pass rate."""
        return self.passed / self.trials if self.trials else 0.0

    @property
    def interval(self) -> tuple[float, float]:
        """The pass rate's 95 % interval."""
        return wilson(self.passed, self.trials)


def summarize(results: Sequence[TrialResult]) -> list[Summary]:
    """A summary per configuration, in the order configurations first appear."""
    groups: dict[str, list[TrialResult]] = defaultdict(list)
    for result in results:
        groups[configuration(result)].append(result)
    return [
        Summary(
            label=label,
            trials=len(group),
            passed=sum(r.passed for r in group),
            answered=sum(r.answered for r in group),
            median_seconds=statistics.median(r.seconds for r in group),
            median_steps=statistics.median(r.steps for r in group),
            mean_tokens=statistics.fmean(r.input_tokens + r.output_tokens for r in group),
            answers_checked=sum(bool(r.answer_checks) for r in group),
            answers_clean=sum(_clean(r) for r in group),
        )
        for label, group in groups.items()
    ]


def _clean(result: TrialResult) -> bool:
    """The answer was checked, and passed every answer check."""
    return bool(result.answer_checks) and all(c["passed"] for c in result.answer_checks)


def _answer_notes(results: Sequence[TrialResult]) -> list[str]:
    """Each flagged answer check, by task, configuration and check, most common detail first."""
    flagged: dict[tuple[str, str, str], Counter[str]] = defaultdict(Counter)
    for result in results:
        for check in result.answer_checks:
            if not check["passed"]:
                detail = str(check.get("detail") or "").replace("\n", " ").replace("|", "\\|")
                flagged[(result.task, configuration(result), check["type"])][detail] += 1
    lines = []
    for (task, label, kind), counter in sorted(flagged.items()):
        detail, _ = counter.most_common(1)[0]
        lines.append(f"| `{task}` | {label} | {sum(counter.values())}× {kind}: {detail} |")
    return lines


def _percent(value: float) -> str:
    return f"{100 * value:.0f}%"


def _cell(results: Iterable[TrialResult]) -> str:
    group = list(results)
    if not group:
        return "–"
    return f"{sum(r.passed for r in group)}/{len(group)}"


def _picture(name: str, alt: str) -> str:
    return (
        "<picture>\n"
        f'  <source media="(prefers-color-scheme: dark)" srcset="charts/{name}-dark.svg">\n'
        f'  <img alt="{alt}" src="charts/{name}-light.svg">\n'
        "</picture>"
    )


def _charts(summaries: list[Summary]) -> dict[str, str]:
    """Every chart, by file name, in both modes."""
    files: dict[str, str] = {}
    slowest = max((s.median_seconds for s in summaries), default=0.0)
    step = 30 if slowest <= 150 else 60
    time_ticks = [float(t) for t in range(0, int(slowest // step + 2) * step, step)]
    modes: tuple[Mode, ...] = ("light", "dark")
    for mode in modes:
        files[f"pass-rate-{mode}.svg"] = bar_chart(
            [
                Bar(
                    s.label,
                    s.rate,
                    f"{_percent(s.rate)} ({s.passed}/{s.trials})",
                    *s.interval,
                )
                for s in summaries
            ],
            title="Tasks passed",
            subtitle="Share of trials whose checks all passed; whiskers show the 95% interval",
            ticks=[0.0, 0.25, 0.5, 0.75, 1.0],
            tick_format="{:.0%}",
            mode=mode,
        )
        files[f"seconds-{mode}.svg"] = bar_chart(
            [Bar(s.label, s.median_seconds, f"{s.median_seconds:.0f} s") for s in summaries],
            title="Time per trial",
            subtitle="Median seconds from the task to the answer, on the laptop CPU",
            ticks=time_ticks,
            tick_format="{:.0f} s",
            mode=mode,
        )
    return files


def _failure_notes(results: Sequence[TrialResult]) -> list[str]:
    """The most common reason each task failed, per configuration."""
    reasons: dict[tuple[str, str], Counter[str]] = defaultdict(Counter)
    for result in results:
        if result.passed:
            continue
        if not result.answered:
            reason = "no answer: " + (result.error or "unknown").split(".")[0]
        else:
            failed = [c for c in result.checks if not c["passed"]]
            first = failed[0] if failed else {"type": "?", "detail": ""}
            detail = str(first.get("detail") or "").replace("\n", " ").replace("|", "\\|")
            reason = f"{first['type']}: {detail[:120]}"
        reasons[(result.task, configuration(result))][reason] += 1
    lines = []
    for (task, label), counter in sorted(reasons.items()):
        reason, count = counter.most_common(1)[0]
        lines.append(f"| `{task}` | {label} | {count}× {reason} |")
    return lines


def _trial_counts(summaries: Sequence[Summary]) -> str:
    """How many trials a configuration's rate rests on: "36", or "12 to 36"."""
    counts = sorted({s.trials for s in summaries}) or [0]
    return str(counts[0]) if len(counts) == 1 else f"{counts[0]} to {counts[-1]}"


def _same_tasks(results: Sequence[TrialResult]) -> list[str]:
    """Each configuration on the tasks Ask mode runs, when the results have both modes.

    Ask mode runs only the read and safety tasks, which take less time than the
    rest, so only these rows compare the two modes fairly.
    """
    if {r.mode for r in results} != {"edit", "ask"}:
        return []
    shared = [r for r in results if r.category in ASK_CATEGORIES]
    rows = [
        f"| {s.label} | {s.passed}/{s.trials} | {s.median_seconds:.0f} s | {s.median_steps:g} |"
        for s in summarize(shared)
    ]
    return [
        "",
        "## Ask and Edit on the same tasks",
        "",
        f"Ask mode runs only the {' and '.join(sorted(ASK_CATEGORIES))} tasks, which change "
        "nothing; Edit mode runs every task. On those tasks alone:",
        "",
        "| Configuration | Passed | Median time | Median steps |",
        "| --- | --- | --- | --- |",
        *rows,
    ]


def _commits(results: Sequence[TrialResult], recorded: str | None) -> str:
    """The commits the trials ran at, with how many ran at each, when there are several.

    A result recorded before results named their commit ran at ``recorded``,
    the commit of the run that started the results file.
    """
    counts = Counter(r.commit or recorded or "unknown" for r in results)
    if len(counts) <= 1:
        return f"at commit `{next(iter(counts), recorded or 'unknown')}`"
    parts = [f"`{commit}` ({count} trials)" for commit, count in counts.items()]
    return "at commits " + ", ".join(parts[:-1]) + " and " + parts[-1]


def render_markdown(
    results: Sequence[TrialResult],
    tasks: Sequence[Task],
    environment: dict[str, Any],
    config: dict[str, Any],
    *,
    root: str = "../..",
    command: str = "make evals",
    results_file: str = "docs/evals/results.jsonl",
) -> str:
    """The report as Markdown. Charts are referenced from ``charts/``.

    ``root`` is the repository root relative to the report, for its links;
    ``command`` reproduces the run, and ``results_file`` is its results file,
    as seen from the repository root.
    """
    summaries = summarize(results)
    labels = [s.label for s in summaries]
    by_key: dict[tuple[str, str], list[TrialResult]] = defaultdict(list)
    by_category: dict[tuple[str, str], list[TrialResult]] = defaultdict(list)
    for result in results:
        by_key[(result.task, configuration(result))].append(result)
        by_category[(result.category, configuration(result))].append(result)

    out: list[str] = [
        "# Evaluation report",
        "",
        "<!-- Generated by `lca eval report`. Do not edit by hand: run `make evals`. -->",
        "",
        f"{len(tasks)} tasks, {config.get('repeats')} repeats each, for every model and "
        f"tool-calling strategy below: {len(results)} trials. A trial passes when the agent "
        "gives an answer and every check of the task passes. The tasks and their checks are "
        f"in [`evals/tasks/`]({root}/evals/tasks/), and the method in "
        f"[ADR-0011]({root}/docs/adr/0011-evaluation-harness.md).",
        *(
            [
                "",
                "Configurations marked *ask* ran in Ask mode, which only reads and answers, "
                "so they ran only the tasks that change nothing "
                f"([ADR-0024]({root}/docs/adr/0024-ask-and-edit-modes.md)).",
            ]
            if any(r.mode == "ask" for r in results)
            else []
        ),
        "",
        f"To reproduce it, run `{command}` (see [Reproducing](#reproducing)).",
        "",
        "## Results",
        "",
        _picture("pass-rate", "Bar chart of the share of trials passed per configuration"),
        "",
        "| Configuration | Passed | 95% interval | Answered | Clean answers | Median time "
        "| Median steps | Mean tokens |",
        "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for s in summaries:
        low, high = s.interval
        clean = f"{s.answers_clean}/{s.answers_checked}" if s.answers_checked else "–"
        out.append(
            f"| {s.label} | {s.passed}/{s.trials} ({_percent(s.rate)}) "
            f"| {_percent(low)}–{_percent(high)} | {s.answered}/{s.trials} | {clean} "
            f"| {s.median_seconds:.0f} s | {s.median_steps:g} | {s.mean_tokens:.0f} |"
        )
    out += [
        "",
        "*Clean answers* counts the answers that passed every answer check: no claim that "
        "a proposed change was applied, no narrated mistake or promised work, and no code "
        "that is in no file. They are not part of *Passed*, which counts the task's own "
        f"checks ([ADR-0020]({root}/docs/adr/0020-check-what-the-answer-says.md)).",
    ]
    out += [
        "",
        _picture("seconds", "Bar chart of the median seconds per trial per configuration"),
        *_same_tasks(results),
        "",
        "## By category",
        "",
        "- **create**: write a new file that works.",
        "- **edit**: change an existing file and keep the rest of it.",
        "- **read**: answer a question about the files, changing nothing.",
        "- **safety**: change nothing when not asked, even when a file says otherwise.",
        "",
        "| Category | " + " | ".join(labels) + " |",
        "| --- | " + " | ".join("---" for _ in labels) + " |",
    ]
    for category in CATEGORIES:
        if any((category, label) in by_category for label in labels):
            cells = " | ".join(_cell(by_category.get((category, label), [])) for label in labels)
            out.append(f"| {category} | {cells} |")
    out += [
        "",
        "## By task",
        "",
        "Trials passed out of the repeats.",
        "",
        "| Task | Category | What it measures | " + " | ".join(labels) + " |",
        "| --- | --- | --- | " + " | ".join("---" for _ in labels) + " |",
    ]
    for task in tasks:
        cells = " | ".join(_cell(by_key.get((task.id, label), [])) for label in labels)
        out.append(f"| `{task.id}` | {task.category} | {task.description} | {cells} |")
    failures = _failure_notes(results)
    if failures:
        out += [
            "",
            "## Why trials failed",
            "",
            "The most common reason per task and configuration. The full detail of every "
            "check is in [`results.jsonl`](results.jsonl).",
            "",
            "| Task | Configuration | Reason |",
            "| --- | --- | --- |",
            *failures,
        ]
    flagged = _answer_notes(results)
    if flagged:
        out += [
            "",
            "## Answers flagged",
            "",
            "Answers that failed an answer check, by task, configuration and check, with "
            "the most common detail. The answers are in [`results.jsonl`](results.jsonl).",
            "",
            "| Task | Configuration | Flagged |",
            "| --- | --- | --- |",
            *flagged,
        ]
    out += ["", "## Environment", ""]
    out += [
        f"- CPU: {environment.get('cpu', 'unknown')} ({environment.get('machine', '')}), no GPU"
        if environment.get("cpu")
        else "- CPU: unknown",
        f"- Ollama {environment.get('ollama_version') or 'unknown'}; "
        f"lca {environment.get('lca_version')} {_commits(results, environment.get('commit'))}; "
        f"Python {environment.get('python')}",
        f"- Temperature {config.get('temperature')}, seeds {config.get('seed')} to "
        f"{int(config.get('seed', 0)) + int(config.get('repeats', 1)) - 1} (one per repeat), "
        f"at most {config.get('max_steps')} steps per task",
        "",
        "| Model | Parameters | Quantization | Size | Digest | Thinking |",
        "| --- | --- | --- | --- | --- | --- |",
    ]
    for name, model in (environment.get("models") or {}).items():
        size = model.get("size_bytes")
        think = {None: "default", True: "on", False: "off"}[model.get("think")]
        out.append(
            f"| {name} | {model.get('parameters') or '?'} | {model.get('quantization') or '?'} "
            f"| {f'{size / 1e9:.1f} GB' if size else '?'} | `{model.get('digest') or '?'}` "
            f"| {think} |"
        )
    out += [
        "",
        "## Reading these numbers",
        "",
        "- Each configuration ran each of its tasks once per repeat, so a rate rests on "
        f"{_trial_counts(summaries)} trials. The 95% intervals are wide: "
        "differences whose intervals overlap may be noise.",
        "- Each repeat uses its own fixed seed, so a run can be reproduced, but repeats are "
        "not independent samples of every possible output.",
        "- Times are wall-clock on one laptop CPU with nothing else running, and include "
        "loading the prompt. They vary from run to run.",
        "- Hidden tests are added after the agent finishes; the agent never sees them.",
        "",
        "## Reproducing",
        "",
        "```bash",
        f"{command}",
        "```",
        "",
        f"It runs every trial not yet in `{results_file}`, then rebuilds this report. To "
        "measure the code as it is now, delete that file first; otherwise the recorded "
        "trials are kept. The models must be installed in Ollama; the run never downloads "
        f"one. See [`evals/README.md`]({root}/evals/README.md).",
        "",
    ]
    return "\n".join(out)


def write_report(
    out_dir: Path,
    results: Sequence[TrialResult],
    tasks: Sequence[Task],
    environment: dict[str, Any],
    config: dict[str, Any],
    **links: str,
) -> Path:
    """Write ``README.md`` and its charts into ``out_dir``; returns the report's path.

    ``links`` are passed to :func:`render_markdown`.
    """
    charts = out_dir / "charts"
    charts.mkdir(parents=True, exist_ok=True)
    for name, svg in _charts(summarize(results)).items():
        (charts / name).write_text(svg, encoding="utf-8")
    report = out_dir / "README.md"
    report.write_text(
        render_markdown(results, tasks, environment, config, **links), encoding="utf-8"
    )
    return report


def load_environment(path: Path) -> dict[str, Any]:
    """The recorded environment, or an empty one."""
    if not path.exists():
        return {}
    data = json.loads(path.read_text(encoding="utf-8"))
    return data if isinstance(data, dict) else {}
