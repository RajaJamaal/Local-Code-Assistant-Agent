"""``lca doctor``: check that Ollama and the model are ready for the agent.

Each check asks Ollama's HTTP API one question and says what to do when the
answer is wrong. Nothing is downloaded or changed: a missing model is
reported with the ``ollama pull`` command to run.
"""

from __future__ import annotations

import sys
from dataclasses import asdict, dataclass, field
from datetime import UTC, datetime
from typing import Any, Literal

import httpx

from lca.agent.budget import TokenBudget
from lca.agent.models import DEFAULT_MODEL, ollama_url
from lca.agent.strategies import StrategyName

Status = Literal["ok", "warn", "fail"]

#: Seconds to wait for each answer from Ollama. They are all metadata, so quick.
TIMEOUT = 5.0


@dataclass
class Check:
    """One line of the report."""

    name: str
    status: Status
    detail: str
    #: What to do about a warning or a failure.
    hint: str | None = None


@dataclass
class Report:
    """Everything ``lca doctor`` found."""

    ollama_url: str
    model: str
    checks: list[Check] = field(default_factory=list)

    @property
    def ok(self) -> bool:
        """True when nothing failed; warnings do not stop the agent."""
        return all(check.status != "fail" for check in self.checks)

    def to_json(self) -> dict[str, Any]:
        """The report for ``--json``."""
        return {**asdict(self), "ok": self.ok}


def diagnose(
    model: str = DEFAULT_MODEL,
    *,
    strategy: StrategyName = "constrained",
    budget: TokenBudget | None = None,
    base_url: str | None = None,
    transport: httpx.BaseTransport | None = None,
) -> Report:
    """Run every check against the Ollama at ``base_url``.

    ``transport`` replaces the network in tests.
    """
    budget = budget or TokenBudget()
    report = Report(ollama_url=ollama_url(base_url), model=model)
    report.checks.append(_python())
    with httpx.Client(base_url=report.ollama_url, timeout=TIMEOUT, transport=transport) as http:
        server = _server(http)
        report.checks.append(server)
        if server.status == "fail":
            return report
        info = _show(http, model)
        if isinstance(info, Check):
            report.checks.append(info)
            return report
        report.checks.extend(
            [
                _model(model, info),
                _capabilities(info, strategy),
                _context(info, budget),
                _loaded(http, model),
            ]
        )
    return report


def _python() -> Check:
    """The Python running lca: the one VS Code's ``localCodeAssistant.pythonPath`` needs."""
    return Check("Python", "ok", f"{sys.executable} (localCodeAssistant.pythonPath in VS Code)")


def _server(http: httpx.Client) -> Check:
    try:
        version = http.get("/api/version").raise_for_status().json()["version"]
    except (httpx.HTTPError, ValueError, KeyError) as exc:
        return Check(
            "Ollama",
            "fail",
            f"no answer at {http.base_url} ({type(exc).__name__})",
            "Start Ollama: `sudo systemctl start ollama` on Linux, or open the Ollama app. "
            "If it runs elsewhere, set OLLAMA_HOST or --ollama-url.",
        )
    return Check("Ollama", "ok", f"{version} at {http.base_url}")


def _show(http: httpx.Client, model: str) -> dict[str, Any] | Check:
    try:
        answer = http.post("/api/show", json={"model": model})
        if answer.status_code == httpx.codes.NOT_FOUND:
            hint = f"Run `ollama pull {model}`."
            return Check("Model", "fail", f"{model} is not installed", hint)
        info: dict[str, Any] = answer.raise_for_status().json()
    except (httpx.HTTPError, ValueError) as exc:
        return Check("Model", "fail", f"Ollama could not describe {model}: {exc}")
    return info


def _model(model: str, info: dict[str, Any]) -> Check:
    details = info.get("details") or {}
    size = details.get("parameter_size")
    quantization = details.get("quantization_level")
    about = ", ".join(part for part in (size and f"{size} parameters", quantization) if part)
    return Check("Model", "ok", f"{model} ({about})" if about else model)


def _capabilities(info: dict[str, Any], strategy: StrategyName) -> Check:
    capabilities: list[str] = info.get("capabilities") or []
    detail = ", ".join(capabilities) or "none reported"
    if "completion" not in capabilities:
        return Check("Capabilities", "fail", detail, "The model cannot write text; pick another.")
    if strategy == "native" and "tools" not in capabilities:
        return Check(
            "Capabilities",
            "fail",
            detail,
            "Native tool calling needs a model with 'tools'; use the constrained strategy.",
        )
    return Check("Capabilities", "ok", detail)


def _context(info: dict[str, Any], budget: TokenBudget) -> Check:
    lengths = [
        value
        for key, value in (info.get("model_info") or {}).items()
        if key.endswith(".context_length") and isinstance(value, int)
    ]
    needed = budget.context_window
    if not lengths:
        return Check("Context", "warn", f"unknown; lca uses {needed:,} tokens")
    length = lengths[0]
    detail = f"{length:,} tokens; lca uses {needed:,}"
    if length < needed:
        return Check("Context", "fail", detail, "Use a model with a longer context window.")
    return Check("Context", "ok", detail)


def _loaded(http: httpx.Client, model: str) -> Check:
    try:
        running = http.get("/api/ps").raise_for_status().json().get("models") or []
    except (httpx.HTTPError, ValueError) as exc:
        return Check("Loaded", "warn", f"unknown ({type(exc).__name__})")
    for entry in running:
        if model in (entry.get("model"), entry.get("name")):
            return Check("Loaded", "ok", "yes" + _until(entry.get("expires_at")))
    return Check(
        "Loaded",
        "ok",
        "no; the first request loads it, which takes a few seconds",
    )


def _until(expires_at: str | None) -> str:
    """ ", for 12 more minutes" from an ISO time, or nothing if it cannot be read."""
    if not expires_at:
        return ""
    try:
        when = datetime.fromisoformat(expires_at)
    except ValueError:
        return ""
    minutes = round((when - datetime.now(UTC)).total_seconds() / 60)
    return f", for {minutes} more minutes" if minutes > 0 else ""


def render(report: Report) -> str:
    """The report as aligned text lines, with a hint under each problem."""
    width = max(len(check.name) for check in report.checks)
    lines = []
    for check in report.checks:
        lines.append(f"{check.status:<4}  {check.name:<{width}}  {check.detail}")
        if check.hint and check.status != "ok":
            lines.append(f"{'':<4}  {'':<{width}}  -> {check.hint}")
    return "\n".join(lines)
