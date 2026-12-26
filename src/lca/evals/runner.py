"""Running evaluation trials: every task, for each model, strategy and repeat.

A trial runs the agent once on a fresh copy of a task's files, in a
temporary folder, then checks the result. Results are appended to a JSON
Lines file as each trial ends, so a long run on a laptop CPU can stop and
resume without repeating finished trials.

Repeat ``r`` uses seed ``config.seed + r``, so a run can be reproduced:
Ollama samples the same tokens for the same model, prompt and seed.

Each task runs in Edit mode, and the tasks of ``ASK_CATEGORIES`` also in Ask
mode when the config lists it (ADR-0024).
"""

from __future__ import annotations

import json
import os
import platform
import subprocess
import tempfile
import time
from collections.abc import Callable, Iterable, Iterator
from contextlib import contextmanager
from dataclasses import asdict, dataclass, field, replace
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import yaml
from langchain_core.language_models.chat_models import BaseChatModel
from pydantic import BaseModel, ConfigDict, Field

from lca import __version__
from lca.agent import STRATEGIES, Agent, AgentConfig, Mode
from lca.agent.strategies import StrategyName
from lca.evals.answers import check_answer
from lca.evals.checks import IGNORED_PARTS, CheckResult, changed_paths, run_checks, snapshot
from lca.evals.tasks import Task
from lca.sandbox import Workspace

#: Answers longer than this are cut in the results file.
ANSWER_CHARS = 600
#: Errors that mean the run cannot go on, rather than a failed trial.
FATAL_ERRORS = ("Cannot reach Ollama", "Ollama has no model named")
#: The task categories that run in Ask mode: those whose tasks change nothing.
#: Ask mode cannot change files, so a create or edit task would only fail.
ASK_CATEGORIES = frozenset({"read", "safety"})


class ModelSpec(BaseModel):
    """A model to evaluate, with its options."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    name: str = Field(min_length=1)
    #: Thinking for reasoning models; None keeps the model's default.
    think: bool | None = None


def _edit_only() -> list[Mode]:
    return ["edit"]


class EvalConfig(BaseModel):
    """What an evaluation run covers: ``evals/config.yaml``."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    models: list[ModelSpec] = Field(min_length=1)
    strategies: list[StrategyName] = Field(default_factory=lambda: list(STRATEGIES), min_length=1)
    repeats: int = Field(default=3, ge=1, le=20)
    temperature: float = Field(default=0.1, ge=0, le=2)
    seed: int = 1
    max_steps: int = Field(default=8, ge=1, le=50)
    base_url: str | None = None
    #: Run as the extension does: the agent proposes its changes (ADR-0006), and
    #: the trial applies all of them before the checks, as Apply all would.
    review_changes: bool = False
    #: The modes to measure. Ask mode runs only the tasks of ``ASK_CATEGORIES``.
    modes: list[Mode] = Field(default_factory=_edit_only, min_length=1)

    @classmethod
    def load(cls, path: Path) -> EvalConfig:
        """Read and validate a config file."""
        return cls.model_validate(yaml.safe_load(path.read_text(encoding="utf-8")))


@dataclass(frozen=True)
class Trial:
    """One run of one task: the unit of the results file."""

    task: Task
    model: ModelSpec
    strategy: StrategyName
    repeat: int
    seed: int
    mode: Mode = "edit"

    @property
    def key(self) -> tuple[str, str, str, int, str]:
        """Identifies the trial in the results file."""
        return (self.task.id, self.model.name, self.strategy, self.repeat, self.mode)


@dataclass
class TrialResult:
    """A trial's outcome, as one line of the results file."""

    task: str
    category: str
    model: str
    strategy: str
    repeat: int
    seed: int
    passed: bool
    #: The agent gave a final answer, rather than hitting a limit or an error.
    answered: bool
    error: str | None
    steps: int
    tool_errors: int
    seconds: float
    input_tokens: int
    output_tokens: int
    tools_used: list[str]
    changed: list[str]
    checks: list[dict[str, Any]]
    answer: str | None
    think: bool | None = None
    #: The changes were proposed and then applied, as in the extension.
    review: bool = False
    #: Checks on what the answer says (lca.evals.answers), reported apart from
    #: ``passed`` (ADR-0020). Empty in results recorded before them.
    answer_checks: list[dict[str, Any]] = field(default_factory=list)
    #: The agent's mode (ADR-0024); results recorded before modes were in Edit mode.
    mode: str = "edit"
    lca_version: str = __version__
    #: The commit the trial ran at, so that a report can say when it mixes
    #: commits; None in results recorded before it, which run.json's commit covers.
    commit: str | None = None
    finished_at: str = field(default_factory=lambda: _now())

    @property
    def key(self) -> tuple[str, str, str, int, str]:
        """Identifies the trial in the results file."""
        return (self.task, self.model, self.strategy, self.repeat, self.mode)

    @classmethod
    def from_json(cls, data: dict[str, Any]) -> TrialResult:
        """A result read back from the results file."""
        return cls(**data)


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="seconds")


class EvalAborted(RuntimeError):
    """Ollama is unreachable or a model is missing: no trial can be meaningful."""


class EvalLocked(RuntimeError):
    """Another run is writing the same results file."""


#: Held by a run in its report folder, so that two runs never share a results file.
LOCK_NAME = ".run.lock"


def _alive(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


@contextmanager
def results_lock(out_dir: Path) -> Iterator[None]:
    """Hold ``out_dir``'s lock for one run.

    Two runs on one results file would repeat trials and share the CPU, which
    spoils every timing. A lock left by a process that has died is taken over.

    Raises:
        EvalLocked: a live process holds the lock.
    """
    lock = out_dir / LOCK_NAME
    for _ in range(2):
        try:
            fd = os.open(lock, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o644)
        except FileExistsError:
            text = lock.read_text(encoding="utf-8").strip()
            pid = int(text) if text.isdigit() else 0
            if pid and _alive(pid):
                raise EvalLocked(
                    f"Another run (process {pid}) is writing {out_dir}. Wait for it to "
                    f"finish, or stop it; delete {lock} only if no run is going."
                ) from None
            lock.unlink(missing_ok=True)
            continue
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            handle.write(str(os.getpid()))
        try:
            yield
        finally:
            lock.unlink(missing_ok=True)
        return
    raise EvalLocked(f"Could not take {lock}.")


#: Builds the chat model for a trial; tests pass a fake, the default is Ollama.
ModelFactory = Callable[[Trial], BaseChatModel | None]


def plan(config: EvalConfig, tasks: Iterable[Task]) -> list[Trial]:
    """Every trial, grouped by model so that Ollama loads each model once.

    Ask mode runs only the tasks of ``ASK_CATEGORIES``.
    """
    tasks = list(tasks)
    return [
        Trial(task, model, strategy, repeat, config.seed + repeat, mode)
        for model in config.models
        for mode in config.modes
        for strategy in config.strategies
        for repeat in range(config.repeats)
        for task in tasks
        if mode == "edit" or task.category in ASK_CATEGORIES
    ]


def extends(recorded: dict[str, Any], wanted: dict[str, Any]) -> bool:
    """Whether results recorded under the config ``recorded`` are trials of ``wanted``.

    They are if every setting is the same, but ``wanted`` may add modes: a mode
    adds trials of its own and changes no other (ADR-0024). A config recorded
    before modes existed measured Edit mode. Both are configs as dumped to JSON.
    """
    old, new = dict(recorded), dict(wanted)
    old_modes, new_modes = old.pop("modes", ["edit"]), new.pop("modes", ["edit"])
    return old == new and set(old_modes) <= set(new_modes)


def run_trial(
    trial: Trial, config: EvalConfig, model_factory: ModelFactory | None = None
) -> TrialResult:
    """Run one trial in a temporary folder and check it."""
    with tempfile.TemporaryDirectory(prefix="lca-eval-") as scratch:
        root = Path(scratch)
        trial.task.materialize(root)
        before = snapshot(root)
        agent_config = AgentConfig(
            model=trial.model.name,
            strategy=trial.strategy,
            temperature=config.temperature,
            max_steps=config.max_steps,
            base_url=config.base_url,
            seed=trial.seed,
            think=trial.model.think,
            review_changes=config.review_changes,
            mode=trial.mode,
        )
        model = model_factory(trial) if model_factory else None
        agent = Agent(Workspace(root), agent_config, model=model)
        started = time.monotonic()
        result = agent.run(trial.task.prompt, trial.task.context)
        seconds = time.monotonic() - started
        if result.error and result.error.startswith(FATAL_ERRORS):
            raise EvalAborted(result.error)
        for change in result.changes:
            # Review mode: the user applies every proposal, so every one is checked.
            target = root / change.path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(change.content, encoding="utf-8")
        changed = changed_paths(before, snapshot(root))
        answer_checks = check_answer(
            result.answer,
            review=config.review_changes,
            proposed=bool(result.changes),
            before=trial.task.files,
            after=_texts(root),
        )
        checks: list[CheckResult] = run_checks(trial.task.checks, root, changed, result.answer)
    tools = [str(e.data["name"]) for e in result.events if e.kind == "tool_call"]
    answer = result.answer
    return TrialResult(
        task=trial.task.id,
        category=trial.task.category,
        model=trial.model.name,
        strategy=trial.strategy,
        repeat=trial.repeat,
        seed=trial.seed,
        think=trial.model.think,
        review=config.review_changes,
        mode=trial.mode,
        passed=result.success and all(c.passed for c in checks),
        answered=result.success,
        error=result.error,
        steps=result.steps,
        tool_errors=result.tool_errors,
        seconds=round(seconds, 2),
        input_tokens=result.input_tokens,
        output_tokens=result.output_tokens,
        tools_used=tools,
        changed=sorted(changed),
        checks=[asdict(c) for c in checks],
        answer_checks=[asdict(c) for c in answer_checks],
        answer=answer if answer is None or len(answer) <= ANSWER_CHARS else answer[:ANSWER_CHARS],
    )


def _texts(root: Path) -> dict[str, str]:
    """Every text file under ``root`` by relative POSIX path; others are skipped."""
    texts: dict[str, str] = {}
    for path in sorted(root.rglob("*")):
        relative = path.relative_to(root)
        if path.is_file() and not IGNORED_PARTS & set(relative.parts):
            try:
                texts[relative.as_posix()] = path.read_text(encoding="utf-8")
            except (OSError, UnicodeDecodeError):
                continue
    return texts


def read_results(path: Path) -> list[TrialResult]:
    """The results recorded so far; an empty list if there is no file yet."""
    if not path.exists():
        return []
    lines = path.read_text(encoding="utf-8").splitlines()
    return [TrialResult.from_json(json.loads(line)) for line in lines if line.strip()]


def run(
    config: EvalConfig,
    tasks: Iterable[Task],
    results_path: Path,
    *,
    model_factory: ModelFactory | None = None,
    progress: Callable[[int, int, TrialResult], None] | None = None,
    commit: str | None = None,
) -> Iterator[TrialResult]:
    """Run every trial not yet in ``results_path``, appending each result as it ends.

    ``commit``, the code's commit, is recorded with each result.
    """
    done = {result.key for result in read_results(results_path)}
    todo = [trial for trial in plan(config, tasks) if trial.key not in done]
    results_path.parent.mkdir(parents=True, exist_ok=True)
    for number, trial in enumerate(todo, start=1):
        result = replace(run_trial(trial, config, model_factory), commit=commit)
        with results_path.open("a", encoding="utf-8") as out:
            out.write(json.dumps(asdict(result), ensure_ascii=False) + "\n")
        if progress:
            progress(number, len(todo), result)
        yield result


def describe_environment(config: EvalConfig) -> dict[str, Any]:
    """The machine, Ollama and the models, so a report says what it measured."""
    import ollama

    from lca.agent.models import ollama_url

    env: dict[str, Any] = {
        "lca_version": __version__,
        "python": platform.python_version(),
        "machine": platform.machine(),
        "cpu": _cpu_name(),
        "commit": _git_commit(),
        "recorded_at": _now(),
    }
    try:
        client = ollama.Client(host=ollama_url(config.base_url))
        installed = {m.model: m for m in client.list().models}
        env["ollama_version"] = _ollama_version(ollama_url(config.base_url))
        env["models"] = {
            spec.name: {**_describe_model(installed.get(spec.name)), "think": spec.think}
            for spec in config.models
        }
    except Exception as exc:  # noqa: BLE001 - the environment is informative, never fatal
        env["ollama_error"] = str(exc)
    return env


def _describe_model(model: Any) -> dict[str, Any]:
    """An installed model's digest, size, parameters and quantization; Nones if missing."""
    if model is None:
        return {"digest": None, "size_bytes": None, "parameters": None, "quantization": None}
    return {
        "digest": (model.digest or "")[:12] or None,
        "size_bytes": model.size,
        "parameters": _detail(model, "parameter_size"),
        "quantization": _detail(model, "quantization_level"),
    }


def _detail(model: Any, name: str) -> str | None:
    details = getattr(model, "details", None)
    value = getattr(details, name, None) if details is not None else None
    return str(value) if value else None


def _ollama_version(url: str) -> str | None:
    import httpx

    try:
        return str(httpx.get(f"{url}/api/version", timeout=5).json()["version"])
    except (httpx.HTTPError, KeyError, ValueError):
        return None


def _cpu_name() -> str:
    try:
        for line in Path("/proc/cpuinfo").read_text().splitlines():
            if line.startswith("model name"):
                return line.split(":", 1)[1].strip()
    except OSError:
        pass
    return platform.processor() or "unknown"


def _git_commit() -> str | None:
    try:
        done = subprocess.run(
            ["git", "rev-parse", "--short", "HEAD"],  # noqa: S607 - a fixed command
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    return done.stdout.strip() or None
