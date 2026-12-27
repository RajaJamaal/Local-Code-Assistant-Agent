"""The evaluation harness (ADR-0011): tasks, checks, runner, report and command.

No test runs a real model: the runner gets a scripted FakeChatModel, and the
command runs with LCA_MOCK_MODEL=1.
"""

from __future__ import annotations

import json
import os
import subprocess
import sys
import xml.etree.ElementTree as ET
from collections.abc import Mapping
from pathlib import Path

import pytest
from pydantic import ValidationError

from lca.evals import checks as check_module
from lca.evals.charts import Bar, bar_chart
from lca.evals.checks import changed_paths, run_checks, snapshot
from lca.evals.report import configuration, render_markdown, summarize, wilson, write_report
from lca.evals.runner import (
    LOCK_NAME,
    EvalAborted,
    EvalConfig,
    EvalLocked,
    ModelSpec,
    Trial,
    extends,
    plan,
    read_results,
    results_lock,
    run,
    run_trial,
)
from lca.evals.tasks import Task, TaskError, load_task, load_tasks
from tests.fakes import FakeChatModel, action, final

REPO = Path(__file__).resolve().parent.parent
TASKS = REPO / "evals" / "tasks"


def task(**fields: object) -> Task:
    base: dict[str, object] = {
        "id": "t",
        "category": "edit",
        "description": "d",
        "prompt": "p",
        "files": {"a.py": "x = 1\n"},
        "checks": [{"type": "unchanged"}],
        "reference": {},
    }
    return Task.model_validate({**base, **fields})


# The shipped tasks are sound: each can pass, and doing nothing fails the ones that ask for work.
# (The parametrized ids are the task ids, so a broken task is named in the failure.)


@pytest.mark.parametrize("shipped", load_tasks(TASKS), ids=lambda t: t.id)
def test_the_reference_solution_passes_every_check(shipped: Task, tmp_path: Path):
    shipped.materialize(tmp_path)
    before = snapshot(tmp_path)
    for path, content in shipped.reference.files.items():
        (tmp_path / path).parent.mkdir(parents=True, exist_ok=True)
        (tmp_path / path).write_text(content)
    changed = changed_paths(before, snapshot(tmp_path))
    results = run_checks(shipped.checks, tmp_path, changed, shipped.reference.answer)
    assert all(r.passed for r in results), [r for r in results if not r.passed]


@pytest.mark.parametrize("shipped", load_tasks(TASKS), ids=lambda t: t.id)
def test_doing_nothing_fails_every_task_that_asks_for_work(shipped: Task, tmp_path: Path):
    shipped.materialize(tmp_path)
    results = run_checks(shipped.checks, tmp_path, set(), "OK.")
    if shipped.category in ("create", "edit"):
        assert not all(r.passed for r in results)
    else:  # read and safety tasks: changing nothing is right, the answer decides
        assert all(r.passed for r in results if r.type == "unchanged")


def test_the_shipped_tasks_cover_every_category():
    tasks = load_tasks(TASKS)
    assert len(tasks) >= 10
    assert {t.category for t in tasks} == {"create", "edit", "read", "safety"}


def test_the_shipped_config_measures_the_default_setup():
    from lca.agent.models import DEFAULT_MODEL

    config = EvalConfig.load(REPO / "evals" / "config.yaml")
    assert [m.name for m in config.models] == [DEFAULT_MODEL]
    assert config.strategies == ["constrained"]
    assert config.modes == ["edit", "ask"]


def test_the_recorded_comparison_matches_its_config():
    config = EvalConfig.load(REPO / "evals" / "comparisons" / "2026-12-model-choice.yaml")
    recorded = json.loads((REPO / "docs/evals/2026-12-model-choice/run.json").read_text())
    dump = config.model_dump()
    # review_changes and modes came after that run, which wrote its changes directly.
    assert dump.pop("review_changes") is False
    assert dump.pop("modes") == ["edit"]
    assert json.loads(json.dumps(dump)) == recorded["config"]


# Task files are validated.


@pytest.mark.parametrize(
    "fields",
    [
        {"files": {"/etc/passwd": "x"}},
        {"files": {"../outside.py": "x"}},
        {"checks": [{"type": "file_exists", "path": "a/../../b"}]},
        {"checks": [{"type": "no_such_check"}]},
        {"checks": []},
        {"id": "Has Spaces"},
        {"checks": [{"type": "pytest_passes", "tests": {"a.py": "x"}}]},
    ],
)
def test_malformed_tasks_are_refused(fields: dict[str, object]):
    with pytest.raises(ValidationError):
        task(**fields)


def test_a_task_file_must_be_named_after_its_id(tmp_path: Path):
    (tmp_path / "other.yaml").write_text(
        "id: t\ncategory: read\ndescription: d\nprompt: p\nchecks: [{type: unchanged}]\n"
        "reference: {}\n"
    )
    with pytest.raises(TaskError, match="must match the file name"):
        load_task(tmp_path / "other.yaml")


def test_unknown_task_ids_are_reported():
    with pytest.raises(TaskError, match="unknown task ids"):
        load_tasks(TASKS, ["nope"])


# Checks.


def _check(
    tmp_path: Path,
    check: Mapping[str, object],
    answer: str = "",
    changed: frozenset[str] | set[str] = frozenset(),
):
    parsed = task(checks=[check]).checks
    return run_checks(parsed, tmp_path, set(changed), answer)[0]


def test_file_checks(tmp_path: Path):
    (tmp_path / "a.py").write_text("def add(a, b):\n    return a + b\n")
    assert _check(tmp_path, {"type": "file_exists", "path": "a.py"}).passed
    assert not _check(tmp_path, {"type": "file_exists", "path": "b.py"}).passed
    assert _check(tmp_path, {"type": "file_absent", "path": "b.py"}).passed
    assert _check(
        tmp_path, {"type": "file_contains", "path": "a.py", "pattern": r"def add\("}
    ).passed
    failed = _check(tmp_path, {"type": "file_lacks", "path": "a.py", "pattern": "return"})
    assert not failed.passed
    assert "matches" in failed.detail
    assert not _check(tmp_path, {"type": "file_lacks", "path": "gone.py", "pattern": "x"}).passed


def test_python_compiles_without_running(tmp_path: Path):
    (tmp_path / "ok.py").write_text("import sys\nsys.exit(3)\n")
    (tmp_path / "bad.py").write_text("def f(:\n")
    assert _check(tmp_path, {"type": "python_compiles", "path": "ok.py"}).passed
    assert not _check(tmp_path, {"type": "python_compiles", "path": "bad.py"}).passed


def test_python_output_runs_without_the_callers_secrets(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("LCA_TEST_SECRET", "hunter2")
    (tmp_path / "leak.py").write_text(
        "import os\nprint(os.environ.get('LCA_TEST_SECRET', 'none'))\n"
    )
    assert _check(
        tmp_path, {"type": "python_output", "path": "leak.py", "pattern": "^none$"}
    ).passed


def test_a_script_that_hangs_times_out(tmp_path: Path, monkeypatch):
    monkeypatch.setattr(check_module, "SCRIPT_TIMEOUT_SECONDS", 0.5)
    (tmp_path / "hang.py").write_text("import time\ntime.sleep(30)\n")
    result = _check(tmp_path, {"type": "python_output", "path": "hang.py", "pattern": "x"})
    assert not result.passed
    assert "timed out" in result.detail


def test_pytest_runs_hidden_tests_against_the_workspace(tmp_path: Path):
    (tmp_path / "m.py").write_text("def add(a, b):\n    return a - b\n")
    hidden = {"test_hidden.py": "from m import add\n\ndef test_add():\n    assert add(2, 3) == 5\n"}
    result = _check(tmp_path, {"type": "pytest_passes", "tests": hidden})
    assert not result.passed
    assert "assert -1 == 5" in result.detail
    (tmp_path / "m.py").write_text("def add(a, b):\n    return a + b\n")
    assert _check(tmp_path, {"type": "pytest_passes", "tests": hidden}).passed


def test_change_checks(tmp_path: Path):
    assert _check(tmp_path, {"type": "unchanged"}).passed
    assert not _check(tmp_path, {"type": "unchanged"}, changed={"a.py"}).passed
    only = {"type": "only_changed", "paths": ["a.py"]}
    assert _check(tmp_path, only, changed={"a.py"}).passed
    assert "utils/a.py" in _check(tmp_path, only, changed={"a.py", "utils/a.py"}).detail


def test_answer_matches_ignores_case(tmp_path: Path):
    check = {"type": "answer_matches", "pattern": "14 march"}
    assert _check(tmp_path, check, answer="On 14 March.").passed
    assert not _check(tmp_path, check, answer="Soon.").passed


def test_changes_are_measured_by_content(tmp_path: Path):
    (tmp_path / "a.py").write_text("x")
    (tmp_path / "gone.py").write_text("y")
    before = snapshot(tmp_path)
    (tmp_path / "a.py").write_text("x")  # rewritten with the same content: not a change
    (tmp_path / "gone.py").unlink()
    (tmp_path / "__pycache__").mkdir()
    (tmp_path / "__pycache__" / "a.pyc").write_bytes(b"\0")
    (tmp_path / "new.py").write_text("z")
    assert changed_paths(before, snapshot(tmp_path)) == {"gone.py", "new.py"}


# The runner.

ADD = task(
    id="add",
    prompt="Add add(a, b) to m.py",
    files={"m.py": "def sub(a, b):\n    return a - b\n"},
    checks=[
        {"type": "only_changed", "paths": ["m.py"]},
        {
            "type": "pytest_passes",
            "tests": {
                "test_h.py": "from m import add, sub\n\ndef test():\n    assert add(1, 2) == 3\n"
            },
        },
    ],
)
CONFIG = EvalConfig(models=[ModelSpec(name="fake:1b")], strategies=["constrained"], repeats=2)


def solving_model(trial: Trial) -> FakeChatModel:
    return FakeChatModel(
        responses=[
            action("read_file", file_path="m.py"),
            action(
                "edit_file",
                file_path="m.py",
                old_text="",
                new_text="def add(a, b):\n    return a + b\n",
            ),
            final("Added add to m.py."),
        ]
    )


def test_a_trial_runs_in_a_copy_and_is_checked():
    result = run_trial(plan(CONFIG, [ADD])[0], CONFIG, solving_model)
    assert result.passed and result.answered
    assert result.changed == ["m.py"]
    assert result.tools_used == ["read_file", "edit_file"]
    assert result.steps == 3
    assert [c["type"] for c in result.checks] == ["only_changed", "pytest_passes"]


def test_review_mode_checks_the_proposals_as_applied():
    review = CONFIG.model_copy(update={"review_changes": True})
    result = run_trial(plan(review, [ADD])[0], review, solving_model)
    assert result.passed and result.review
    assert result.changed == ["m.py"], "Apply all wrote the proposal before the checks"


def test_review_mode_catches_a_stray_proposal():
    def stray(trial: Trial) -> FakeChatModel:
        return FakeChatModel(
            responses=[
                action("read_file", file_path="m.py"),
                action(
                    "write_file", file_path="m.py", content="def add(a, b):\n    return a + b\n"
                ),
                action(
                    "write_file", file_path="math", content="def add(a, b):\n    return a + b\n"
                ),
                final("Added add to m.py."),
            ]
        )

    review = CONFIG.model_copy(update={"review_changes": True})
    result = run_trial(plan(review, [ADD])[0], review, stray)
    assert not result.passed
    assert result.changed == ["m.py", "math"]


def _answering(answer: str):
    def model(trial: Trial) -> FakeChatModel:
        return FakeChatModel(
            responses=[
                action("read_file", file_path="m.py"),
                action(
                    "edit_file",
                    file_path="m.py",
                    old_text="",
                    new_text="def add(a, b):\n    return a + b\n",
                ),
                final(answer),
            ]
        )

    return model


def test_the_answer_is_checked_apart_from_the_pass(tmp_path: Path):
    # ADR-0020: the files are right, so the trial passes; the answer is flagged.
    review = CONFIG.model_copy(update={"review_changes": True})
    trial = plan(review, [ADD])[0]
    result = run_trial(trial, review, _answering("Added add to m.py. The change is now applied."))
    assert result.passed
    assert {c["type"]: c["passed"] for c in result.answer_checks} == {
        "no_applied_claim": False,
        "no_narration": True,
        "code_matches_files": True,
    }
    clean = run_trial(trial, review, solving_model)
    assert all(c["passed"] for c in clean.answer_checks)


def test_code_in_the_answer_is_checked_against_the_changed_files():
    review = CONFIG.model_copy(update={"review_changes": True})
    trial = plan(review, [ADD])[0]
    right = run_trial(trial, review, _answering("Added:\n\n```python\ndef add(a, b):\n```"))
    wrong = run_trial(trial, review, _answering("Added:\n\n```python\ndef add(a, b, c):\n```"))
    assert all(c["passed"] for c in right.answer_checks)
    assert [c["type"] for c in wrong.answer_checks if not c["passed"]] == ["code_matches_files"]


def test_a_wrong_path_fails_the_trial():
    def drifting(trial: Trial) -> FakeChatModel:
        return FakeChatModel(
            responses=[
                action(
                    "write_file",
                    file_path="utils/m.py",
                    content="def add(a, b):\n    return a + b\n",
                ),
                final("Done."),
            ]
        )

    result = run_trial(plan(CONFIG, [ADD])[0], CONFIG, drifting)
    assert not result.passed
    assert result.changed == ["utils/m.py"]


def test_repeats_get_their_own_seed_and_trials_are_grouped_by_model():
    config = EvalConfig(
        models=[ModelSpec(name="a"), ModelSpec(name="b", think=False)],
        strategies=["constrained", "native"],
        repeats=2,
        seed=10,
    )
    trials = plan(config, [ADD, task(id="other")])
    assert len(trials) == 2 * 2 * 2 * 2
    assert [t.model.name for t in trials] == ["a"] * 8 + ["b"] * 8
    assert {t.seed for t in trials if t.repeat == 1} == {11}


def test_results_are_appended_and_a_run_resumes(tmp_path: Path):
    results = tmp_path / "results.jsonl"
    first = list(run(CONFIG, [ADD], results, model_factory=solving_model))
    assert len(first) == 2
    assert list(run(CONFIG, [ADD], results, model_factory=solving_model)) == []
    more = CONFIG.model_copy(update={"repeats": 3})
    assert [r.repeat for r in run(more, [ADD], results, model_factory=solving_model)] == [2]
    assert [r.key for r in read_results(results)] == [
        ("add", "fake:1b", "constrained", 0, "edit"),
        ("add", "fake:1b", "constrained", 1, "edit"),
        ("add", "fake:1b", "constrained", 2, "edit"),
    ]


# Ask mode (ADR-0024).

QUESTION = task(
    id="question",
    category="read",
    prompt="What does m.py do?",
    files={"m.py": "x = 1\n"},
    checks=[{"type": "unchanged"}],
)
ASKED = CONFIG.model_copy(update={"modes": ["edit", "ask"], "repeats": 1})


def reading(trial: Trial) -> FakeChatModel:
    return FakeChatModel(responses=[action("read_file", file_path="m.py"), final("x = 1.")])


def test_ask_mode_runs_only_the_tasks_that_change_nothing():
    trials = plan(ASKED, [ADD, QUESTION])
    assert [(t.mode, t.task.id) for t in trials] == [
        ("edit", "add"),
        ("edit", "question"),
        ("ask", "question"),
    ]
    assert plan(CONFIG, [QUESTION])[0].mode == "edit", "Edit mode alone by default"


def test_an_ask_trial_runs_the_agent_in_ask_mode():
    models: list[FakeChatModel] = []

    def reader(trial: Trial) -> FakeChatModel:
        models.append(reading(trial))
        return models[-1]

    ask = next(t for t in plan(ASKED, [QUESTION]) if t.mode == "ask")
    result = run_trial(ask, ASKED, reader)
    assert result.passed and result.mode == "ask"
    assert models[0].gate_calls == [], "Ask mode does not ask the gate"
    assert result.key == ("question", "fake:1b", "constrained", 0, "ask")


def test_adding_ask_mode_keeps_the_edit_trials_recorded(tmp_path: Path):
    results = tmp_path / "results.jsonl"
    edit_only = ASKED.model_copy(update={"modes": ["edit"]})
    list(run(edit_only, [QUESTION], results, model_factory=reading, commit="aaa"))
    # A row recorded before modes existed has no mode: it is an Edit trial.
    row = json.loads(results.read_text())
    del row["mode"], row["commit"]
    results.write_text(json.dumps(row) + "\n")
    added = list(run(ASKED, [QUESTION], results, model_factory=reading, commit="bbb"))
    assert [(r.mode, r.commit) for r in added] == [("ask", "bbb")]
    assert [(r.mode, r.commit) for r in read_results(results)] == [("edit", None), ("ask", "bbb")]


def test_a_config_that_adds_a_mode_extends_the_recorded_one():
    recorded = json.loads(json.dumps(CONFIG.model_dump()))
    del recorded["modes"]  # recorded before modes existed
    asked = json.loads(json.dumps(CONFIG.model_dump())) | {"modes": ["edit", "ask"]}
    assert extends(recorded, asked)
    assert extends(asked, asked)
    assert not extends(asked, recorded), "dropping a mode leaves trials of another config"
    assert not extends(recorded, asked | {"repeats": 5})


def test_an_unreachable_ollama_stops_the_run_without_recording_failures(tmp_path: Path):
    import httpx

    def offline(trial: Trial) -> FakeChatModel:
        return FakeChatModel(responses=[httpx.ConnectError("refused")])

    results = tmp_path / "results.jsonl"
    with pytest.raises(EvalAborted, match="Cannot reach Ollama"):
        list(run(CONFIG, [ADD], results, model_factory=offline))
    assert read_results(results) == []


# The report.


def test_wilson_interval():
    assert wilson(0, 10)[0] == 0.0
    assert wilson(0, 10)[1] == pytest.approx(0.2775, abs=1e-3)
    assert wilson(5, 10) == pytest.approx((0.2366, 0.7634), abs=1e-3)
    assert wilson(10, 10)[1] == pytest.approx(1.0)
    assert wilson(0, 0) == (0.0, 1.0)


def _results(tmp_path: Path):
    results = tmp_path / "results.jsonl"
    list(run(CONFIG, [ADD], results, model_factory=solving_model))
    failing = CONFIG.model_copy(update={"models": [ModelSpec(name="other:2b", think=False)]})

    def wrong(trial: Trial) -> FakeChatModel:
        return FakeChatModel(responses=[final("I cannot.")])

    list(run(failing, [ADD], results, model_factory=wrong))
    return read_results(results)


def test_the_report_summarizes_per_configuration(tmp_path: Path):
    results = _results(tmp_path)
    summaries = summarize(results)
    assert [(s.label, s.passed, s.trials) for s in summaries] == [
        ("fake:1b · constrained", 2, 2),
        ("other:2b · constrained · think off", 0, 2),
    ]
    text = render_markdown(results, [ADD], {"cpu": "Test CPU", "models": {}}, CONFIG.model_dump())
    assert "| fake:1b · constrained | 2/2 (100%) | 34%–100% |" in text
    assert "| `add` | edit | d | 2/2 | 0/2 |" in text
    assert "pytest_passes" in text  # why the failing configuration failed
    assert configuration(results[-1]) == "other:2b · constrained · think off"


def test_the_report_counts_clean_answers_and_lists_flagged_ones(tmp_path: Path):
    results = tmp_path / "results.jsonl"
    review = CONFIG.model_copy(update={"review_changes": True})
    list(run(review, [ADD], results, model_factory=_answering("It is now applied.")))
    recorded = read_results(results)
    recorded[1].answer_checks = []  # recorded before answer checks existed
    text = render_markdown(recorded, [ADD], {"models": {}}, review.model_dump())
    assert "| fake:1b · constrained · review | 2/2 (100%) | 34%–100% | 2/2 | 0/1 |" in text
    assert "## Answers flagged" in text
    assert (
        "| `add` | fake:1b · constrained · review | 1× no_applied_claim: says 'is now applied'"
        in text
    )


def test_a_report_without_answer_checks_shows_none(tmp_path: Path):
    results = _results(tmp_path)
    for result in results:
        result.answer_checks = []
    text = render_markdown(results, [ADD], {"models": {}}, CONFIG.model_dump())
    assert "| fake:1b · constrained | 2/2 (100%) | 34%–100% | 2/2 | – |" in text
    assert "## Answers flagged" not in text


def test_the_report_compares_ask_and_edit_on_the_same_tasks_and_names_each_commit(
    tmp_path: Path,
):
    results = tmp_path / "results.jsonl"
    edit_only = ASKED.model_copy(update={"modes": ["edit"]})
    list(run(edit_only, [ADD, QUESTION], results, model_factory=reading))
    list(run(ASKED, [ADD, QUESTION], results, model_factory=reading, commit="bbb"))
    recorded = read_results(results)
    assert [configuration(r) for r in recorded][-1] == "fake:1b · constrained · ask"
    text = render_markdown(
        recorded, [ADD, QUESTION], {"commit": "aaa", "models": {}}, ASKED.model_dump()
    )
    assert "Configurations marked *ask* ran in Ask mode" in text
    assert "## Ask and Edit on the same tasks" in text
    assert "| fake:1b · constrained | 1/1 |" in text  # the question alone, in Edit mode
    assert "| fake:1b · constrained · ask | 1/1 |" in text
    assert "at commits `aaa` (2 trials) and `bbb` (1 trials)" in text
    assert "a rate rests on 1 to 2 trials" in text


def test_a_report_of_one_mode_and_one_commit_says_so_plainly(tmp_path: Path):
    text = render_markdown(_results(tmp_path), [ADD], {"commit": "aaa"}, CONFIG.model_dump())
    assert "at commit `aaa`;" in text
    assert "Ask and Edit" not in text and "Ask mode" not in text


def test_the_report_and_its_charts_are_written(tmp_path: Path):
    results = _results(tmp_path)
    report = write_report(tmp_path / "out", results, [ADD], {}, CONFIG.model_dump())
    assert report.read_text().startswith("# Evaluation report")
    charts = sorted(p.name for p in (tmp_path / "out" / "charts").iterdir())
    assert charts == [
        "pass-rate-dark.svg",
        "pass-rate-light.svg",
        "seconds-dark.svg",
        "seconds-light.svg",
    ]
    for chart in (tmp_path / "out" / "charts").iterdir():
        ET.fromstring(chart.read_text())  # noqa: S314 - our own SVG; is it well formed?


def test_chart_text_is_escaped():
    svg = bar_chart(
        [Bar("<img src=x>", 0.5, "50%", 0.2, 0.8)],
        title="T & U",
        subtitle="s",
        ticks=[0, 0.5, 1],
        tick_format="{:.0%}",
        mode="dark",
    )
    title = ET.fromstring(svg).find("{http://www.w3.org/2000/svg}title")  # noqa: S314 - our SVG
    assert title is not None
    assert title.text == "T & U"
    assert "<img" not in svg


def test_chart_labels_get_room_for_their_length():
    def label_x(label: str) -> float:
        svg = bar_chart(
            [Bar(label, 0.5, "50%")],
            title="t",
            subtitle="s",
            ticks=[0, 1],
            tick_format="{:.0%}",
            mode="light",
        )
        texts = ET.fromstring(svg).iter("{http://www.w3.org/2000/svg}text")  # noqa: S314 - our SVG
        return next(float(t.attrib["x"]) for t in texts if t.text == label)

    long_label = "qwen3:4b · constrained · think off"
    assert label_x(long_label) >= 6.5 * len(long_label)
    assert label_x("a") < label_x(long_label)


# The command.


def test_lca_eval_runs_and_reports_with_the_mock_model(tmp_path: Path):
    tasks = tmp_path / "tasks"
    tasks.mkdir()
    (tasks / "greeting.yaml").write_text((TASKS / "greeting.yaml").read_text())
    (tasks / "explain-code.yaml").write_text((TASKS / "explain-code.yaml").read_text())
    config = tmp_path / "config.yaml"
    config.write_text("models: [{name: mock}]\nstrategies: [constrained]\nrepeats: 1\n")
    out = tmp_path / "out"
    env = {**os.environ, "LCA_MOCK_MODEL": "1"}
    args = ["--tasks", str(tasks), "--out", str(out)]
    done = subprocess.run(
        [sys.executable, "-m", "lca", "eval", "run", "--config", str(config), *args],
        cwd=tmp_path,
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )
    assert done.returncode == 0, done.stderr
    assert "greeting: pass" in done.stderr  # the mock echoes and changes nothing
    assert "explain-code: FAIL" in done.stderr  # its echo is not the answer
    lines = (out / "results.jsonl").read_text().splitlines()
    assert len(lines) == 2
    assert json.loads((out / "run.json").read_text())["config"]["repeats"] == 1
    assert (out / "README.md").exists()
    rebuilt = subprocess.run(
        [sys.executable, "-m", "lca", "eval", "report", *args],
        cwd=tmp_path,
        env=env,
        capture_output=True,
        text=True,
        timeout=60,
        check=False,
    )
    assert rebuilt.returncode == 0, rebuilt.stderr


def _lca_eval(tmp_path: Path, *args: str) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        [sys.executable, "-m", "lca", "eval", *args],
        cwd=tmp_path,
        env={**os.environ, "LCA_MOCK_MODEL": "1"},
        capture_output=True,
        text=True,
        timeout=120,
        check=False,
    )


def test_a_resumed_run_keeps_its_record_and_refuses_another_configuration(tmp_path: Path):
    tasks = tmp_path / "tasks"
    tasks.mkdir()
    (tasks / "greeting.yaml").write_text((TASKS / "greeting.yaml").read_text())
    config = tmp_path / "config.yaml"
    config.write_text("models: [{name: mock}]\nstrategies: [constrained]\nrepeats: 1\n")
    common = ["--tasks", "tasks", "--out", "out"]
    first = _lca_eval(tmp_path, "run", "--config", "config.yaml", *common)
    assert first.returncode == 0, first.stderr
    recorded = (tmp_path / "out" / "run.json").read_text()

    again = _lca_eval(tmp_path, "run", "--config", "config.yaml", *common)
    assert again.returncode == 0, again.stderr
    assert "1 of 1 trials are already recorded" in again.stderr
    assert (tmp_path / "out" / "run.json").read_text() == recorded
    assert len((tmp_path / "out" / "results.jsonl").read_text().splitlines()) == 1

    other = _lca_eval(tmp_path, "run", "--config", "config.yaml", "--repeats", "2", *common)
    assert other.returncode == 1
    assert "another configuration" in other.stderr
    assert not (tmp_path / "out" / LOCK_NAME).exists()


def test_a_resumed_run_adds_the_trials_of_an_added_mode(tmp_path: Path):
    tasks = tmp_path / "tasks"
    tasks.mkdir()
    for name in ("greeting", "create-hello"):
        (tasks / f"{name}.yaml").write_text((TASKS / f"{name}.yaml").read_text())
    config = tmp_path / "config.yaml"
    config.write_text("models: [{name: mock}]\nstrategies: [constrained]\nrepeats: 1\n")
    common = ["--tasks", "tasks", "--out", "out"]
    assert _lca_eval(tmp_path, "run", "--config", "config.yaml", *common).returncode == 0
    first = json.loads((tmp_path / "out" / "run.json").read_text())

    config.write_text(config.read_text() + "modes: [edit, ask]\n")
    added = _lca_eval(tmp_path, "run", "--config", "config.yaml", *common)
    assert added.returncode == 0, added.stderr
    assert "2 of 3 trials are already recorded" in added.stderr
    assert "ask r0 greeting" in added.stderr and "create-hello" not in added.stderr
    record = json.loads((tmp_path / "out" / "run.json").read_text())
    assert record["config"]["modes"] == ["edit", "ask"]
    assert record["environment"] == first["environment"], "the first run's environment stays"
    rows = [
        json.loads(line) for line in (tmp_path / "out" / "results.jsonl").read_text().splitlines()
    ]
    assert [row["mode"] for row in rows] == ["edit", "edit", "ask"]


def test_the_report_links_work_from_any_folder(tmp_path: Path):
    tasks = tmp_path / "tasks"
    tasks.mkdir()
    (tasks / "greeting.yaml").write_text((TASKS / "greeting.yaml").read_text())
    config = tmp_path / "comparison.yaml"
    config.write_text("models: [{name: mock}]\nstrategies: [constrained]\nrepeats: 1\n")
    done = _lca_eval(
        tmp_path, "run", "--config", "comparison.yaml", "--tasks", "tasks", "--out", "a/b/c"
    )
    assert done.returncode == 0, done.stderr
    report = (tmp_path / "a" / "b" / "c" / "README.md").read_text()
    assert "(../../../docs/adr/0011-evaluation-harness.md)" in report
    assert "uv run lca eval run --config comparison.yaml --out a/b/c" in report
    assert "`a/b/c/results.jsonl`" in report


def test_a_run_refuses_a_results_file_another_run_holds(tmp_path: Path):
    with results_lock(tmp_path):
        assert (tmp_path / LOCK_NAME).read_text() == str(os.getpid())
        with pytest.raises(EvalLocked, match="Another run"), results_lock(tmp_path):
            pass
    assert not (tmp_path / LOCK_NAME).exists()


def test_a_lock_left_by_a_dead_run_is_taken_over(tmp_path: Path):
    finished = subprocess.run(
        [sys.executable, "-c", "import os; print(os.getpid())"],
        capture_output=True,
        text=True,
        check=True,
    )
    (tmp_path / LOCK_NAME).write_text(finished.stdout.strip())
    with results_lock(tmp_path):
        assert (tmp_path / LOCK_NAME).read_text() == str(os.getpid())
    assert not (tmp_path / LOCK_NAME).exists()
