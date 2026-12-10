"""Shared fixtures: a temporary workspace, a fake model and CLI helpers.

Nothing here needs Ollama, and no test writes into the repository.
"""

import importlib.util
import logging
import subprocess
import sys
from collections.abc import Callable, Iterator
from pathlib import Path
from types import ModuleType

import pytest
from langchain_core.messages import AIMessage

from tests.fakes import FakeChatModel

REPO_ROOT = Path(__file__).resolve().parents[1]
CLI_PATH = REPO_ROOT / "scripts" / "cli" / "langgraph_agent.py"


@pytest.fixture
def workspace(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """An empty project folder that is also the current directory.

    The tools sandbox paths against the current directory, so this is the
    workspace they may touch. Its parent, ``tmp_path``, is "outside".
    """
    root = tmp_path / "proj"
    root.mkdir()
    monkeypatch.chdir(root)
    return root


@pytest.fixture(autouse=True)
def _restore_logging() -> Iterator[None]:
    """Undo ``logging.basicConfig`` calls, such as AgentManager's, after each test."""
    root = logging.getLogger()
    before = list(root.handlers)
    yield
    for handler in root.handlers[:]:
        if handler not in before:
            root.removeHandler(handler)
            handler.close()


@pytest.fixture
def fake_llm(monkeypatch: pytest.MonkeyPatch) -> Callable[..., FakeChatModel]:
    """Replace ChatOllama in the agent with a scripted FakeChatModel.

    Call the fixture with the replies in order; it returns the fake so the
    test can inspect what the agent sent.
    """

    def install(*responses: AIMessage | Exception) -> FakeChatModel:
        model = FakeChatModel(responses=list(responses))

        def factory(**kwargs: object) -> FakeChatModel:
            model.init_kwargs.update(kwargs)
            return model

        monkeypatch.setattr("src.agent.graph.ChatOllama", factory)
        return model

    return install


@pytest.fixture(scope="session")
def cli() -> ModuleType:
    """The CLI script, imported as a module so tests can call its functions."""
    spec = importlib.util.spec_from_file_location("langgraph_agent_cli", CLI_PATH)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.fixture
def run_cli(workspace: Path) -> Callable[..., subprocess.CompletedProcess[str]]:
    """Run the CLI in a subprocess inside the workspace, as the extension does."""

    def run(*args: str, env: dict[str, str] | None = None) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [sys.executable, str(CLI_PATH), *args],
            cwd=workspace,
            env=env,
            capture_output=True,
            text=True,
            timeout=60,
            check=False,
        )

    return run
