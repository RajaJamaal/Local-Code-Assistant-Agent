"""Problems in Python files after a change (lca/tools/diagnostics.py).

Each case is a mistake qwen3:4b made in the Phase 6 evaluation, or a
neighbour of one.
"""

from pathlib import Path

import pytest
from langchain_core.tools import BaseTool

from lca.sandbox import Workspace
from lca.tools import diagnostics
from lca.tools.files import FileToolState, make_file_tools


def file_tools(workspace: Path, *, review: bool = False) -> dict[str, BaseTool]:
    state = FileToolState(review=review)
    return {tool.name: tool for tool in make_file_tools(Workspace(workspace), state)}


@pytest.fixture
def tools(workspace: Path) -> dict[str, BaseTool]:
    return file_tools(workspace)


def write(tools: dict[str, BaseTool], path: str, content: str) -> str:
    return tools["write_file"].invoke({"file_path": path, "content": content})


def test_a_name_used_but_not_imported_is_reported(tools, workspace: Path):
    (workspace / "text_utils.py").write_text("def slugify(text):\n    return text\n")
    reply = write(tools, "tests/test_text_utils.py", "def test_it():\n    assert slugify('a')\n")
    assert reply.startswith("Successfully wrote")
    assert "Problems found" in reply
    assert (
        "tests/test_text_utils.py line 2: undefined name 'slugify'; text_utils.py defines it: "
        "add `from text_utils import slugify`"
    ) in reply


def test_no_import_is_suggested_when_the_name_is_defined_in_two_places(tools, workspace: Path):
    (workspace / "a.py").write_text("def helper():\n    pass\n")
    (workspace / "b.py").write_text("def helper():\n    pass\n")
    reply = write(tools, "c.py", "helper()\n")
    assert "c.py line 1: undefined name 'helper'" in reply
    assert "add `from" not in reply


def test_a_half_done_rename_is_reported_in_the_file_that_still_imports_the_old_name(
    tools, workspace: Path
):
    (workspace / "greetings.py").write_text("def greet(name):\n    return name\n")
    (workspace / "app.py").write_text("from greetings import greet\n\nprint(greet('Ada'))\n")
    tools["read_file"].invoke({"file_path": "greetings.py"})
    reply = tools["edit_file"].invoke(
        {"file_path": "greetings.py", "old_text": "def greet(", "new_text": "def welcome("}
    )
    assert "app.py line 1: imports greet from greetings, which does not define greet" in reply


def test_an_import_of_a_missing_name_is_reported_in_the_changed_file(tools, workspace: Path):
    (workspace / "greetings.py").write_text("def welcome(name):\n    return name\n")
    reply = write(tools, "app.py", "from greetings import greet\n\nprint(greet('Ada'))\n")
    assert "app.py line 1: imports greet from greetings, which does not define greet" in reply


def test_imports_inside_a_package_and_relative_imports_are_resolved(tools, workspace: Path):
    (workspace / "geometry").mkdir()
    (workspace / "geometry" / "__init__.py").write_text("")
    (workspace / "geometry" / "shapes.py").write_text("def square_area(s):\n    return s * s\n")
    reply = write(
        tools,
        "geometry/report.py",
        "from .shapes import circle_area, square_area\nfrom geometry import shapes\n",
    )
    assert "imports circle_area from geometry.shapes" in reply
    assert "square_area from" not in reply
    assert "imports shapes" not in reply  # a submodule, not a missing name


def test_a_syntax_error_is_reported(tools, workspace: Path):
    reply = write(tools, "broken.py", "def f(:\n    pass\n")
    assert "broken.py line 1: syntax error" in reply


def test_correct_code_and_other_files_get_no_problems(tools, workspace: Path):
    (workspace / "text_utils.py").write_text("def slugify(text):\n    return text\n")
    clean = "from text_utils import slugify\n\n\ndef test_it():\n    assert slugify('a')\n"
    assert "Problems" not in write(tools, "test_text_utils.py", clean)
    assert "Problems" not in write(tools, "notes.md", "slugify(")


def test_names_from_star_imports_or_module_getattr_are_not_guessed(tools, workspace: Path):
    (workspace / "star.py").write_text("from os.path import *\n")
    (workspace / "lazy.py").write_text("def __getattr__(name):\n    return name\n")
    reply = write(tools, "app.py", "from star import anything\nfrom lazy import other\n")
    assert "Problems" not in reply


def test_review_mode_checks_the_proposed_content(workspace: Path):
    tools = file_tools(workspace, review=True)
    (workspace / "greetings.py").write_text("def greet(name):\n    return name\n")
    (workspace / "app.py").write_text("from greetings import greet\n")
    tools["read_file"].invoke({"file_path": "greetings.py"})
    reply = tools["write_file"].invoke(
        {"file_path": "greetings.py", "content": "def welcome(name):\n    return name\n"}
    )
    assert reply.startswith("Proposed")
    assert "app.py line 1: imports greet from greetings" in reply
    assert (workspace / "greetings.py").read_text().startswith("def greet")  # nothing written


def test_a_failing_check_never_breaks_the_tool(tools, workspace: Path, monkeypatch):
    def boom(*args: object) -> list[str]:
        raise RuntimeError("boom")

    monkeypatch.setattr(diagnostics, "_problems", boom)
    assert write(tools, "a.py", "x = undefined_name\n") == "Successfully wrote to 'a.py'"


def test_the_list_of_problems_is_kept_short(tools, workspace: Path):
    body = "\n".join(f"print(name_{i})" for i in range(20))
    reply = write(tools, "many.py", body + "\n")
    assert reply.count("undefined name") == diagnostics.MAX_PROBLEMS
