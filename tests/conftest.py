"""Shared fixtures: a temporary workspace, a fake model and a CLI runner.

Nothing here needs Ollama, and no test writes into the repository.
"""

import os
import subprocess
import sys
from collections.abc import Callable
from pathlib import Path

import pytest
from langchain_core.messages import AIMessage

from lca.agent import Agent, AgentConfig
from lca.sandbox import Workspace
from tests.fakes import FakeChatModel


@pytest.fixture
def workspace(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """An empty project folder that is also the current directory.

    Its parent, ``tmp_path``, is "outside": tests use it to check that
    nothing escapes.
    """
    root = tmp_path / "proj"
    root.mkdir()
    monkeypatch.chdir(root)
    return root


@pytest.fixture
def fake_llm(monkeypatch: pytest.MonkeyPatch) -> Callable[..., FakeChatModel]:
    """Replace ChatOllama with a scripted FakeChatModel.

    Call the fixture with the replies in order; it returns the fake so the
    test can inspect what the agent sent.
    """

    def install(*responses: AIMessage | Exception) -> FakeChatModel:
        model = FakeChatModel(responses=list(responses))

        def factory(**kwargs: object) -> FakeChatModel:
            model.init_kwargs.update(kwargs)
            return model

        monkeypatch.setattr("lca.agent.models.ChatOllama", factory)
        return model

    return install


@pytest.fixture
def make_agent(workspace: Path) -> Callable[..., Agent]:
    """An Agent on the workspace; keyword arguments go to AgentConfig."""

    def make(model: FakeChatModel | None = None, **config: object) -> Agent:
        return Agent(Workspace(workspace), AgentConfig(**config), model=model)  # type: ignore[arg-type]

    return make


@pytest.fixture
def run_cli(workspace: Path) -> Callable[..., subprocess.CompletedProcess[str]]:
    """Run ``python -m lca`` in a subprocess inside the workspace, as the extension does.

    The model is the mock unless the test passes its own environment.
    """

    def run(
        *args: str, env: dict[str, str] | None = None, stdin: str | None = None
    ) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [sys.executable, "-m", "lca", *args],
            cwd=workspace,
            env=env if env is not None else {**os.environ, "LCA_MOCK_MODEL": "1"},
            input=stdin,
            capture_output=True,
            text=True,
            timeout=60,
            check=False,
        )

    return run
