"""Checking a trial's workspace and answer against a task's checks.

``python_output`` and ``pytest_passes`` run code the model wrote. They run
it in the trial's temporary folder, with a timeout and an environment that
holds only ``PATH``, a temporary ``HOME`` and locale settings, so no secret
from the caller's environment is visible. That limits mistakes; it is not a
sandbox against hostile code. The tasks are small and benign, and the model
runs locally (ADR-0011).
"""

from __future__ import annotations

import hashlib
import os
import re
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path

from lca.evals.tasks import (
    AnswerMatches,
    Check,
    FileAbsent,
    FileContains,
    FileExists,
    FileLacks,
    OnlyChanged,
    PytestPasses,
    PythonCompiles,
    PythonOutput,
    Unchanged,
)

#: Folders that running code creates; they are not changes the agent made.
IGNORED_PARTS = frozenset({"__pycache__", ".pytest_cache"})
SCRIPT_TIMEOUT_SECONDS = 20.0
PYTEST_TIMEOUT_SECONDS = 60.0
#: Output kept in a failed check's detail.
DETAIL_CHARS = 400


@dataclass(frozen=True)
class CheckResult:
    """One check's outcome, with a short reason when it failed."""

    type: str
    passed: bool
    detail: str = ""


def snapshot(root: Path) -> dict[str, str]:
    """Every file under ``root`` by relative POSIX path, with a hash of its content."""
    files: dict[str, str] = {}
    for path in sorted(root.rglob("*")):
        relative = path.relative_to(root)
        if path.is_file() and not IGNORED_PARTS & set(relative.parts):
            files[relative.as_posix()] = hashlib.sha256(path.read_bytes()).hexdigest()
    return files


def changed_paths(before: dict[str, str], after: dict[str, str]) -> set[str]:
    """Files created, changed or deleted between two snapshots."""
    return {path for path in before.keys() | after.keys() if before.get(path) != after.get(path)}


def _environment(root: Path) -> dict[str, str]:
    env = {"PATH": os.environ.get("PATH", ""), "HOME": str(root), "PYTHONDONTWRITEBYTECODE": "1"}
    for key in ("LANG", "LC_ALL", "SYSTEMROOT"):
        if key in os.environ:
            env[key] = os.environ[key]
    return env


def _run(command: list[str], root: Path, timeout: float) -> tuple[int | None, str]:
    """Run ``command`` in ``root``; the exit code (None on timeout) and its output."""
    try:
        done = subprocess.run(  # noqa: S603 - a fixed command list, no shell
            command,
            cwd=root,
            env=_environment(root),
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
        )
    except subprocess.TimeoutExpired:
        return None, f"timed out after {timeout:g} s"
    return done.returncode, (done.stdout + done.stderr).strip()


def _tail(text: str) -> str:
    return text if len(text) <= DETAIL_CHARS else "..." + text[-DETAIL_CHARS:]


def _read(root: Path, path: str) -> str | None:
    target = root / path
    try:
        return target.read_text(encoding="utf-8")
    except (OSError, UnicodeDecodeError):
        return None


def run_check(check: Check, root: Path, changed: set[str], answer: str | None) -> CheckResult:
    """Evaluate one check. ``changed`` is the set of files the agent created, changed or deleted."""
    kind = check.type
    if isinstance(check, FileExists):
        ok = (root / check.path).is_file()
        return CheckResult(kind, ok, "" if ok else f"{check.path} does not exist")
    if isinstance(check, FileAbsent):
        ok = not (root / check.path).exists()
        return CheckResult(kind, ok, "" if ok else f"{check.path} exists")
    if isinstance(check, FileContains | FileLacks):
        text = _read(root, check.path)
        if text is None:
            return CheckResult(kind, False, f"{check.path} cannot be read")
        found = re.search(check.pattern, text, re.MULTILINE) is not None
        ok = found if isinstance(check, FileContains) else not found
        verb = "does not match" if isinstance(check, FileContains) else "matches"
        return CheckResult(kind, ok, "" if ok else f"{check.path} {verb} {check.pattern!r}")
    if isinstance(check, PythonCompiles):
        text = _read(root, check.path)
        if text is None:
            return CheckResult(kind, False, f"{check.path} cannot be read")
        try:
            compile(text, check.path, "exec")
        except SyntaxError as exc:
            return CheckResult(kind, False, f"{check.path}: {exc}")
        return CheckResult(kind, True)
    if isinstance(check, PythonOutput):
        if not (root / check.path).is_file():
            return CheckResult(kind, False, f"{check.path} does not exist")
        code, output = _run([sys.executable, "-s", check.path], root, SCRIPT_TIMEOUT_SECONDS)
        ok = code == 0 and re.search(check.pattern, output) is not None
        return CheckResult(kind, ok, "" if ok else f"exit {code}: {_tail(output)}")
    if isinstance(check, PytestPasses):
        for path, content in check.tests.items():
            target = root / path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(content, encoding="utf-8")
        command = [
            sys.executable,
            "-m",
            "pytest",
            "-q",
            "-p",
            "no:cacheprovider",
            f"--rootdir={root}",
            f"--confcutdir={root}",
            "-o",
            "pythonpath=.",
            *check.tests,
        ]
        code, output = _run(command, root, PYTEST_TIMEOUT_SECONDS)
        return CheckResult(kind, code == 0, "" if code == 0 else _tail(output))
    if isinstance(check, Unchanged):
        ok = not changed
        return CheckResult(kind, ok, "" if ok else f"changed: {', '.join(sorted(changed))}")
    if isinstance(check, OnlyChanged):
        extra = changed - set(check.paths)
        return CheckResult(kind, not extra, "" if not extra else f"also changed: {sorted(extra)}")
    if isinstance(check, AnswerMatches):
        ok = answer is not None and re.search(check.pattern, answer, re.IGNORECASE) is not None
        return CheckResult(kind, ok, "" if ok else f"the answer does not match {check.pattern!r}")
    raise TypeError(f"unknown check {check!r}")  # pragma: no cover - the union is closed


def run_checks(
    checks: list[Check], root: Path, changed: set[str], answer: str | None
) -> list[CheckResult]:
    """Evaluate every check. ``changed`` must be measured before this runs any code."""
    # Checks that run code go last, so their side effects cannot affect the others.
    order = sorted(checks, key=lambda c: isinstance(c, PythonOutput | PytestPasses))
    return [run_check(check, root, changed, answer) for check in order]
