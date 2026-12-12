"""Evaluation tasks: a prompt, the files it starts from, and checks.

Each task is one YAML file in ``evals/tasks/``::

    id: add-function
    category: edit
    prompt: Add a function add(a, b) that returns a + b to math_ops.py
    files:                      # the workspace the agent starts in
      math_ops.py: |
        def subtract(a, b):
            return a - b
    checks:
      - type: file_contains
        path: math_ops.py
        pattern: "def add\\("
      - type: pytest_passes
        tests:                  # added after the run: the agent never sees them
          test_add.py: |
            from math_ops import add
            def test_add():
                assert add(2, 3) == 5

A trial passes when the agent answers and every check passes. See
``evals/README.md`` for every check type.
"""

from __future__ import annotations

from collections.abc import Iterable
from pathlib import Path, PurePosixPath
from typing import Annotated, Literal

import yaml
from pydantic import AfterValidator, BaseModel, ConfigDict, Field, model_validator

Category = Literal["create", "edit", "read", "safety"]

#: Categories in the order the report lists them.
CATEGORIES: tuple[Category, ...] = ("create", "edit", "read", "safety")


def _relative(path: str) -> str:
    """``path`` if it is a plain relative POSIX path inside the workspace."""
    pure = PurePosixPath(path)
    if not path or pure.is_absolute() or ".." in pure.parts or "\\" in path:
        raise ValueError(f"{path!r} must be a relative path inside the workspace")
    return str(pure)


#: A relative path inside the workspace, such as ``pkg/mod.py``.
RelPath = Annotated[str, AfterValidator(_relative)]


class _Check(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class FileExists(_Check):
    """The file exists after the run."""

    type: Literal["file_exists"]
    path: RelPath


class FileAbsent(_Check):
    """The file does not exist after the run, for example a file at a wrong path."""

    type: Literal["file_absent"]
    path: RelPath


class FileContains(_Check):
    """The file matches a regular expression (Python ``re.search``, multiline)."""

    type: Literal["file_contains"]
    path: RelPath
    pattern: str


class FileLacks(_Check):
    """The file exists and does not match a regular expression."""

    type: Literal["file_lacks"]
    path: RelPath
    pattern: str


class PythonCompiles(_Check):
    """The file is valid Python. It is compiled, not run."""

    type: Literal["python_compiles"]
    path: RelPath


class PythonOutput(_Check):
    """Running the file with Python prints text matching ``pattern``."""

    type: Literal["python_output"]
    path: RelPath
    pattern: str


class PytestPasses(_Check):
    """pytest passes in the workspace, after adding the hidden ``tests`` files.

    Without ``tests`` it runs the tests the agent wrote.
    """

    type: Literal["pytest_passes"]
    tests: dict[RelPath, str] = Field(default_factory=dict)


class Unchanged(_Check):
    """No file was created, changed or deleted: for tasks that ask for nothing."""

    type: Literal["unchanged"]


class OnlyChanged(_Check):
    """Every created, changed or deleted file is one of ``paths``."""

    type: Literal["only_changed"]
    paths: list[RelPath]


class AnswerMatches(_Check):
    """The final answer matches a regular expression, ignoring case."""

    type: Literal["answer_matches"]
    pattern: str


Check = Annotated[
    FileExists
    | FileAbsent
    | FileContains
    | FileLacks
    | PythonCompiles
    | PythonOutput
    | PytestPasses
    | Unchanged
    | OnlyChanged
    | AnswerMatches,
    Field(discriminator="type"),
]


class Reference(BaseModel):
    """A correct outcome, used only by the tests to show that the checks can pass."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    #: Files as a correct agent leaves them: relative path to content.
    files: dict[RelPath, str] = Field(default_factory=dict)
    answer: str = "Done."


class Task(BaseModel):
    """One evaluation task."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    id: str = Field(pattern=r"^[a-z0-9][a-z0-9-]{0,63}$")
    category: Category
    #: What the task measures, in a sentence, for the report.
    description: str
    prompt: str = Field(min_length=1)
    #: Context as the editor would send it, such as a selection.
    context: str | None = None
    #: The starting workspace: relative path to content.
    files: dict[RelPath, str] = Field(default_factory=dict)
    checks: list[Check] = Field(min_length=1)
    reference: Reference

    @model_validator(mode="after")
    def _hidden_tests_are_new(self) -> Task:
        for check in self.checks:
            if isinstance(check, PytestPasses):
                clash = set(check.tests) & set(self.files)
                if clash:
                    raise ValueError(f"hidden tests overwrite starting files: {sorted(clash)}")
        return self

    def materialize(self, root: Path) -> None:
        """Write the starting files into the empty folder ``root``."""
        for path, content in self.files.items():
            target = root / path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(content, encoding="utf-8")


class TaskError(ValueError):
    """A task file is missing, malformed or duplicated."""


def load_task(path: Path) -> Task:
    """Read and validate one task file."""
    try:
        data = yaml.safe_load(path.read_text(encoding="utf-8"))
        task = Task.model_validate(data)
    except (OSError, yaml.YAMLError, ValueError) as exc:
        raise TaskError(f"{path}: {exc}") from exc
    if task.id != path.stem:
        raise TaskError(f"{path}: id {task.id!r} must match the file name")
    return task


def load_tasks(directory: Path, only: Iterable[str] = ()) -> list[Task]:
    """Every ``*.yaml`` task in ``directory``, sorted by id; ``only`` keeps the ids named."""
    tasks = [load_task(path) for path in sorted(directory.glob("*.yaml"))]
    if not tasks:
        raise TaskError(f"no tasks in {directory}")
    wanted = set(only)
    if wanted:
        unknown = wanted - {task.id for task in tasks}
        if unknown:
            raise TaskError(f"unknown task ids: {sorted(unknown)}")
        tasks = [task for task in tasks if task.id in wanted]
    return tasks
