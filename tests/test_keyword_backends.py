"""The two keyword-matching backends: the CLI's simple runner and
src/agent/simple_agent_improved.py. Phase 3 removes both (ADR-0003)."""

from pathlib import Path

import pytest

from lca.agent.simple_agent_improved import run_improved_agent


@pytest.fixture
def simple(cli):
    return cli.create_simple_runner()


def test_simple_runner_creates_and_reads(simple, workspace: Path):
    assert "Successfully wrote" in simple("Create a file called a.txt with content hi", None)
    assert (workspace / "a.txt").read_text() == "hi"
    assert simple("read file a.txt", None) == "hi"


def test_simple_runner_adds_txt_to_names_without_an_extension(simple, workspace: Path):
    simple("Create a file called notes with content x", None)
    assert (workspace / "notes.txt").exists()


def test_simple_runner_explains_itself_for_unknown_requests(simple, workspace):
    assert "Simple backend can" in simple("What is the meaning of life?", None)


@pytest.mark.finding("BUG-1")
@pytest.mark.xfail(reason="BUG-1: 'ls' matches inside 'tools'; fixed in Phase 3")
def test_simple_runner_name_containing_ls(simple, workspace: Path):
    simple("Create a file called tools.py with content x = 1", None)
    assert (workspace / "tools.py").read_text() == "x = 1"


@pytest.mark.finding("BUG-1")
@pytest.mark.xfail(reason="BUG-1: keywords are matched inside the context; fixed in Phase 3")
def test_simple_runner_ignores_keywords_in_the_context(simple, workspace: Path):
    context = "if ready:\n    go()\nelse:\n    wait()"
    simple("Create a file called a.txt with content hi", context)
    assert (workspace / "a.txt").exists()


def test_keyword_agent_creates_a_lowercase_file(workspace: Path):
    run_improved_agent("Create a file called notes.txt with content hello")
    assert (workspace / "notes.txt").read_text() == "hello"


@pytest.mark.finding("BUG-4")
@pytest.mark.xfail(reason="BUG-4: names and content are lowercased; fixed in Phase 3")
def test_keyword_agent_keeps_case(workspace: Path):
    run_improved_agent("Create a file called Greet.py with content print('Hello World')")
    assert (workspace / "Greet.py").read_text() == "print('Hello World')"


@pytest.mark.finding("BUG-4")
@pytest.mark.xfail(reason="BUG-4: the word after 'file' is taken as the name; fixed in Phase 3")
def test_keyword_agent_name_before_the_word_file(workspace: Path):
    run_improved_agent("Create a README.md file with content # My Project")
    assert (workspace / "README.md").read_text() == "# My Project"


@pytest.mark.finding("BUG-4")
@pytest.mark.xfail(reason="BUG-4: only prompts containing 'file' create files; fixed in Phase 3")
def test_keyword_agent_script_without_the_word_file(workspace: Path):
    run_improved_agent("Create a Python script called calculator.py with content print(2+2)")
    assert (workspace / "calculator.py").exists()
