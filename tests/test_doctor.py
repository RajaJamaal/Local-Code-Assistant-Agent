"""lca doctor (lca/doctor.py) against a fake Ollama: no network."""

import json
import sys
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx
import pytest

from lca.agent.budget import TokenBudget
from lca.cli import main
from lca.doctor import diagnose, render

MODEL = "phi4-mini:3.8b"
SHOW = {
    "capabilities": ["completion", "tools"],
    "details": {"parameter_size": "3.8B", "quantization_level": "Q4_K_M"},
    "model_info": {"general.architecture": "phi3", "phi3.context_length": 131072},
}


def ollama(
    *,
    show: dict[str, Any] | None = None,
    running: list[dict[str, Any]] | None = None,
    installed: bool = True,
) -> httpx.MockTransport:
    """A fake Ollama answering the three endpoints doctor uses."""

    def handle(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/version":
            return httpx.Response(200, json={"version": "0.18.0"})
        if request.url.path == "/api/show":
            assert json.loads(request.content) == {"model": MODEL}
            if not installed:
                return httpx.Response(404, json={"error": f"model '{MODEL}' not found"})
            return httpx.Response(200, json=SHOW if show is None else show)
        if request.url.path == "/api/ps":
            return httpx.Response(200, json={"models": running or []})
        return httpx.Response(404)

    return httpx.MockTransport(handle)


def statuses(report) -> dict[str, str]:
    return {check.name: check.status for check in report.checks}


def test_a_ready_setup_passes():
    report = diagnose(MODEL, base_url="http://ollama:1", transport=ollama())
    assert report.ok
    assert statuses(report) == dict.fromkeys(
        ["Python", "Ollama", "Model", "Capabilities", "Context", "Loaded"], "ok"
    )
    details = {check.name: check.detail for check in report.checks}
    assert details["Python"] == f"{sys.executable} (localCodeAssistant.pythonPath in VS Code)"
    assert details["Ollama"] == "0.18.0 at http://ollama:1"
    assert details["Model"] == "phi4-mini:3.8b (3.8B parameters, Q4_K_M)"
    assert details["Context"] == "131,072 tokens; lca uses 4,096"
    assert details["Loaded"].startswith("no;")


def test_a_loaded_model_shows_how_long_it_stays():
    expires = (datetime.now(UTC) + timedelta(minutes=12, seconds=10)).isoformat()
    running = [{"name": MODEL, "model": MODEL, "expires_at": expires}]
    report = diagnose(MODEL, transport=ollama(running=running))
    assert report.checks[-1].detail == "yes, for 12 more minutes"


def test_ollama_down_fails_with_a_hint():
    def refuse(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused", request=request)

    report = diagnose(MODEL, transport=httpx.MockTransport(refuse))
    assert not report.ok
    assert [c.name for c in report.checks] == ["Python", "Ollama"], "the Python path shows anyway"
    assert "systemctl start ollama" in (report.checks[1].hint or "")


def test_a_missing_model_is_not_downloaded_but_named():
    report = diagnose(MODEL, transport=ollama(installed=False))
    assert not report.ok
    assert report.checks[-1].hint == f"Run `ollama pull {MODEL}`."


def test_native_tool_calls_need_the_tools_capability():
    show = {**SHOW, "capabilities": ["completion"]}
    assert diagnose(MODEL, strategy="constrained", transport=ollama(show=show)).ok
    native = diagnose(MODEL, strategy="native", transport=ollama(show=show))
    assert statuses(native)["Capabilities"] == "fail"


@pytest.mark.parametrize(
    ("model_info", "status"),
    [({"llama.context_length": 2048}, "fail"), ({}, "warn")],
)
def test_the_context_window_must_fit_the_budget(model_info, status):
    report = diagnose(MODEL, transport=ollama(show={**SHOW, "model_info": model_info}))
    assert statuses(report)["Context"] == status
    assert report.ok is (status == "warn")


def test_a_smaller_budget_accepts_a_smaller_window():
    show = {**SHOW, "model_info": {"llama.context_length": 2048}}
    budget = TokenBudget(context_window=2048, max_output_tokens=512)
    assert diagnose(MODEL, budget=budget, transport=ollama(show=show)).ok


def test_render_puts_hints_under_problems():
    report = diagnose(MODEL, transport=ollama(installed=False))
    lines = render(report).splitlines()
    assert lines[0].startswith("ok    Python")
    assert lines[1].startswith("ok    Ollama")
    assert lines[2].startswith("fail  Model")
    assert lines[3].strip() == f"-> Run `ollama pull {MODEL}`."


def test_cli_exit_codes_and_json(monkeypatch, capsys):
    transports = iter([ollama(), ollama(installed=False)])
    real_client = httpx.Client

    def client(**kwargs: Any) -> httpx.Client:
        return real_client(**{**kwargs, "transport": next(transports)})

    monkeypatch.setattr("lca.doctor.httpx.Client", client)
    assert main(["doctor", "--model", MODEL]) == 0
    assert "ok    Capabilities  completion, tools" in capsys.readouterr().out
    assert main(["doctor", "--model", MODEL, "--json"]) == 1
    report = json.loads(capsys.readouterr().out)
    assert report["ok"] is False and report["checks"][-1]["status"] == "fail"
