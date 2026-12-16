"""Problems in Python files after a change, for the model to fix before it answers.

An editor shows a syntax error or an undefined name the moment the code is
typed. The model has no editor, and in the Phase 6 evaluation qwen3:4b made
exactly these mistakes and answered as if all was well:

- a test file that used ``slugify`` without importing it;
- a rename that changed ``greetings.py`` but left ``app.py`` importing the
  old name.

So after ``write_file`` or ``edit_file`` changes a Python file, the tool's
reply lists the problems this module finds:

- a syntax error;
- names used but never defined, found by pyflakes;
- ``from module import name`` where ``module`` is a file in the project
  that does not define ``name``, both in the changed file and in the files
  that import from it.

The checks read files through :class:`~lca.tools.files.FileToolState`, so in
review mode they see the proposed content. They never run the code, and they
never raise: a check that fails is skipped.
"""

from __future__ import annotations

import ast
import os
from collections.abc import Iterator
from pathlib import Path
from typing import TYPE_CHECKING

from pyflakes import checker
from pyflakes import messages as flakes

from lca.sandbox import DENIED_PARTS, Workspace

if TYPE_CHECKING:
    from lca.tools.files import FileToolState

#: Python files looked at for imports, at most; a larger project is cut short.
MAX_FILES = 200
#: Problems reported at most, so that the reply stays short.
MAX_PROBLEMS = 8
#: The pyflakes messages that mean the code fails when it runs.
_FATAL = (flakes.UndefinedName, flakes.UndefinedLocal, flakes.UndefinedExport)
_SKIPPED_DIRS = {*DENIED_PARTS, "__pycache__"}


def python_problems(workspace: Workspace, state: FileToolState, target: Path) -> list[str]:
    """Problems in ``target`` and in the project files that import from it.

    Returns an empty list for a file that is not Python, or when nothing is wrong.
    """
    if target.suffix != ".py":
        return []
    try:
        return _problems(workspace, state, target)[:MAX_PROBLEMS]
    except Exception:  # noqa: BLE001 - a diagnostic must never break the tool
        return []


def format_problems(problems: list[str]) -> str:
    """The problems as a paragraph to add to a tool's reply; empty when there are none."""
    if not problems:
        return ""
    lines = "\n".join(f"- {problem}" for problem in problems)
    return f"\nProblems found; fix them before you answer:\n{lines}"


def _problems(workspace: Workspace, state: FileToolState, target: Path) -> list[str]:
    shown = workspace.relative(target)
    source = state.read(workspace, target)
    try:
        tree = ast.parse(source, filename=shown)
    except SyntaxError as exc:
        return [f"{shown} line {exc.lineno}: syntax error: {exc.msg}"]
    modules = _project_modules(workspace, state)
    problems = _undefined_names(workspace, state, target, tree, modules)
    problems += _broken_imports(workspace, state, target, tree, modules)
    changed = _module_name(workspace, target)
    for path in modules.values():
        if path == target:
            continue
        text = state.read(workspace, path)
        if changed.rpartition(".")[2] not in text:
            continue
        try:
            other = ast.parse(text)
        except SyntaxError:
            continue
        problems += _broken_imports(workspace, state, path, other, modules, only=changed)
    return problems


def _undefined_names(
    workspace: Workspace,
    state: FileToolState,
    target: Path,
    tree: ast.Module,
    modules: dict[str, Path],
) -> list[str]:
    """pyflakes' undefined names, each with the import that fixes it when one is clear.

    Told only "undefined name 'slugify'", qwen3:4b edited the line that used
    the name instead of importing it. So when exactly one other project
    module defines the name, the problem says which, as an editor's quick fix
    would.
    """
    shown = workspace.relative(target)
    found = checker.Checker(tree, filename=shown)
    problems = []
    for message in sorted(found.messages, key=lambda m: m.lineno):
        if not isinstance(message, _FATAL):
            continue
        text = f"{shown} line {message.lineno}: {message.message % message.message_args}"
        if isinstance(message, flakes.UndefinedName):
            name = message.message_args[0]
            text += _import_hint(workspace, state, target, name, modules)
        problems.append(text)
    return problems


def _import_hint(
    workspace: Workspace,
    state: FileToolState,
    target: Path,
    name: str,
    modules: dict[str, Path],
) -> str:
    """``; add `from x import name``` when exactly one other project module defines it."""
    owners = []
    for module, path in modules.items():
        if path == target:
            continue
        defined = _defined_names(state.read(workspace, path))
        if defined and name in defined:
            owners.append((module, path))
    if len(owners) != 1:
        return ""
    module, path = owners[0]
    return f"; {workspace.relative(path)} defines it: add `from {module} import {name}`"


def _broken_imports(
    workspace: Workspace,
    state: FileToolState,
    path: Path,
    tree: ast.Module,
    modules: dict[str, Path],
    only: str | None = None,
) -> list[str]:
    """``from x import y`` lines in ``path`` whose project module ``x`` lacks ``y``."""
    shown = workspace.relative(path)
    problems = []
    for node in ast.walk(tree):
        if not isinstance(node, ast.ImportFrom):
            continue
        module = _resolve(workspace, path, node, modules)
        if module is None or (only is not None and module != only):
            continue
        defined = _defined_names(state.read(workspace, modules[module]))
        if defined is None:
            continue
        for alias in node.names:
            name = alias.name
            if name != "*" and name not in defined and f"{module}.{name}" not in modules:
                problems.append(
                    f"{shown} line {node.lineno}: imports {name} from {module}, "
                    f"which does not define {name}"
                )
    return problems


def _resolve(
    workspace: Workspace, path: Path, node: ast.ImportFrom, modules: dict[str, Path]
) -> str | None:
    """The project module an import names, or None if it is not one of the project's."""
    if node.level:
        package = _module_name(workspace, path).split(".")[: -node.level]
        name = ".".join([*package, *([node.module] if node.module else [])])
        return name if name in modules else None
    if not node.module:
        return None
    if node.module in modules:
        return node.module
    # A script imports modules next to it: its folder is on sys.path.
    folder = _module_name(workspace, path).rpartition(".")[0]
    local = f"{folder}.{node.module}" if folder else node.module
    return local if local in modules else None


def _defined_names(source: str) -> set[str] | None:
    """Names a module defines at its top level, or None when that cannot be known."""
    try:
        tree = ast.parse(source)
    except SyntaxError:
        return None
    names: set[str] = set()
    for node in _top_level(tree.body):
        if isinstance(node, ast.FunctionDef | ast.AsyncFunctionDef | ast.ClassDef):
            names.add(node.name)
        elif isinstance(node, ast.Assign | ast.AnnAssign | ast.AugAssign):
            targets = node.targets if isinstance(node, ast.Assign) else [node.target]
            for target in targets:
                names.update(n.id for n in ast.walk(target) if isinstance(n, ast.Name))
        elif isinstance(node, ast.Import | ast.ImportFrom):
            for alias in node.names:
                if alias.name == "*":
                    return None  # anything could come from there
                names.add(alias.asname or alias.name.split(".")[0])
    if "__getattr__" in names:
        return None
    return names


def _top_level(body: list[ast.stmt]) -> Iterator[ast.stmt]:
    """Top-level statements, including those inside if, try and with blocks."""
    for node in body:
        yield node
        if isinstance(node, ast.If | ast.With):
            yield from _top_level(node.body)
            yield from _top_level(getattr(node, "orelse", []))
        elif isinstance(node, ast.Try):
            for block in (node.body, node.orelse, node.finalbody):
                yield from _top_level(block)
            for handler in node.handlers:
                yield from _top_level(handler.body)


def _module_name(workspace: Workspace, path: Path) -> str:
    """``pkg/mod.py`` is ``pkg.mod``; ``pkg/__init__.py`` is ``pkg``."""
    parts = list(Path(workspace.relative(path)).with_suffix("").parts)
    if parts and parts[-1] == "__init__":
        parts.pop()
    return ".".join(parts)


def _project_modules(workspace: Workspace, state: FileToolState) -> dict[str, Path]:
    """The project's Python files by module name, proposed files included."""
    paths: set[Path] = {path for path in state.pending if path.suffix == ".py"}
    for folder, dirs, files in os.walk(workspace.root):
        dirs[:] = sorted(d for d in dirs if d not in _SKIPPED_DIRS and not d.startswith("."))
        for name in sorted(files):
            if name.endswith(".py"):
                paths.add(Path(folder, name))
        if len(paths) >= MAX_FILES:
            break
    modules = {}
    for path in sorted(paths)[:MAX_FILES]:
        name = _module_name(workspace, path)
        if name:
            modules[name] = path
    return modules
