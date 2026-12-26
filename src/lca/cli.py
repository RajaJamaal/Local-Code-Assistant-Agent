"""The ``lca`` command: ``lca run`` for one task, ``lca chat`` for several.

``lca serve`` serves an editor, ``lca doctor`` checks the setup, and
``lca eval`` runs the evaluation tasks and writes the report (ADR-0011).

The VS Code extension runs ``python -m lca run --json --context-stdin``. The
answer is the last line on stdout; progress goes to stderr. The exit code is
0 when the task succeeded and 1 when it failed.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import os
import sys
from collections.abc import Callable, Sequence
from dataclasses import replace
from pathlib import Path
from typing import TextIO

from lca import __version__
from lca.agent import MODES, STRATEGIES, Agent, AgentConfig, AgentEvent
from lca.agent.models import DEFAULT_MODEL
from lca.sandbox import SandboxError, Workspace

EXIT_OK = 0
EXIT_FAILED = 1
EXIT_INTERRUPTED = 130


def build_parser() -> argparse.ArgumentParser:
    """The command-line parser, with its ``run``, ``chat``, ``serve``, ``doctor`` and ``eval``
    subcommands."""
    defaults = AgentConfig()
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--model", default=DEFAULT_MODEL, help="Ollama model (%(default)s)")
    common.add_argument(
        "--strategy",
        choices=STRATEGIES,
        default=defaults.strategy,
        help="How the model calls tools (%(default)s); see docs/adr/0002",
    )
    common.add_argument(
        "--mode",
        choices=MODES,
        default=defaults.mode,
        help="ask only reads and answers; edit may change files (%(default)s); see docs/adr/0024",
    )
    common.add_argument(
        "--temperature", type=float, default=defaults.temperature, help="(%(default)s)"
    )
    common.add_argument(
        "--max-steps",
        type=int,
        default=defaults.max_steps,
        help="Model steps per task before it stops (%(default)s)",
    )
    common.add_argument(
        "--context-tokens",
        type=int,
        default=defaults.budget.max_context_tokens,
        help="Most tokens of context sent with a task; the rest is cut (%(default)s)",
    )
    common.add_argument(
        "--workspace",
        type=Path,
        default=Path("."),
        help="The folder the agent may read and change (the current folder)",
    )
    common.add_argument("--ollama-url", help="Ollama server (OLLAMA_HOST or %(default)s)")
    common.add_argument("-v", "--verbose", action="store_true", help="Log details to stderr")

    parser = argparse.ArgumentParser(
        prog="lca", description="A coding agent for a small local model served by Ollama."
    )
    parser.add_argument("--version", action="version", version=f"lca {__version__}")
    commands = parser.add_subparsers(dest="command", required=True)

    run = commands.add_parser("run", parents=[common], help="Carry out one task and exit")
    run.add_argument("task", help="What to do; put -- before it if it starts with -")
    source = run.add_mutually_exclusive_group()
    source.add_argument("--context", help="Context for the task, such as file contents")
    source.add_argument(
        "--context-stdin",
        action="store_true",
        help="Read the context from stdin: an argument is size-limited and visible in ps",
    )
    run.add_argument(
        "--json", action="store_true", help="Print the result as one JSON object on stdout"
    )

    commands.add_parser(
        "chat", parents=[common], help="Carry out tasks typed at a prompt, one at a time"
    )

    serve = commands.add_parser(
        "serve",
        help="Serve an editor over JSON-RPC: one long-lived process (docs/protocol.md)",
    )
    serve.add_argument(
        "--stdio",
        action="store_true",
        required=True,
        help="Use stdin and stdout (the only transport)",
    )
    serve.add_argument("-v", "--verbose", action="store_true", help="Log details to stderr")

    doctor = commands.add_parser(
        "doctor", help="Check that Ollama and the model are ready; exit 1 if not"
    )
    doctor.add_argument("--model", default=DEFAULT_MODEL, help="Ollama model (%(default)s)")
    doctor.add_argument(
        "--strategy",
        choices=STRATEGIES,
        default=defaults.strategy,
        help="The strategy the model must support (%(default)s)",
    )
    doctor.add_argument("--ollama-url", help="Ollama server (OLLAMA_HOST or %(default)s)")
    doctor.add_argument("--json", action="store_true", help="Print the report as JSON")
    doctor.add_argument("-v", "--verbose", action="store_true", help="Log details to stderr")

    evaluate = commands.add_parser(
        "eval", help="Run the evaluation tasks and write the report (evals/README.md)"
    )
    evaluate.add_argument("-v", "--verbose", action="store_true", help="Log details to stderr")
    actions = evaluate.add_subparsers(dest="eval_command", required=True)
    paths = argparse.ArgumentParser(add_help=False)
    paths.add_argument(
        "--tasks", type=Path, default=Path("evals/tasks"), help="Task folder (%(default)s)"
    )
    paths.add_argument(
        "--out", type=Path, default=Path("docs/evals"), help="Report folder (%(default)s)"
    )
    eval_run = actions.add_parser(
        "run",
        parents=[paths],
        help="Run every trial not yet in the results file, then write the report",
    )
    eval_run.add_argument(
        "--config", type=Path, default=Path("evals/config.yaml"), help="(%(default)s)"
    )
    eval_run.add_argument("--only", nargs="+", default=[], metavar="ID", help="Only these tasks")
    eval_run.add_argument("--repeats", type=int, help="Override the config's repeats")
    eval_run.add_argument(
        "--models", nargs="+", metavar="NAME", help="Only these models from the config"
    )
    actions.add_parser(
        "report", parents=[paths], help="Rebuild the report from the results file only"
    )
    return parser


def _progress(stream: TextIO) -> Callable[[AgentEvent], None]:
    """Print progress events as short lines, for a person or the extension's log."""

    def show(event: AgentEvent) -> None:
        data = event.data
        if event.kind == "context_cut":
            print(
                f"[context] about {data['tokens']} tokens, cut to {data['limit']}"
                " (--context-tokens)",
                file=stream,
            )
        elif event.kind == "model_step":
            tokens = data.get("input_tokens")
            detail = f", {tokens} prompt tokens" if tokens is not None else ""
            print(f"[step {event.step}] model replied in {data['seconds']} s{detail}", file=stream)
        elif event.kind == "tool_call":
            args = ", ".join(f"{k}={_short(v)}" for k, v in data["args"].items())
            print(f"[step {event.step}] {data['name']}({args})", file=stream)
        elif event.kind == "tool_result" and not data["ok"]:
            print(f"[step {event.step}] {_short(data['output'], 200)}", file=stream)
        elif event.kind == "invalid_reply":
            print(f"[step {event.step}] invalid reply: {data['reason']}", file=stream)
        stream.flush()

    return show


def _short(value: object, limit: int = 60) -> str:
    text = repr(value)
    return text if len(text) <= limit else text[: limit - 3] + "..."


def _run(agent: Agent, task: str, context: str | None, as_json: bool) -> int:
    """Run one task; print the answer as it streams, or one JSON object at the end."""
    streamed: list[str] = []

    def show(delta: str) -> None:
        streamed.append(delta)
        print(delta, end="", flush=True)

    try:
        result = agent.run(
            task, context, on_event=_progress(sys.stderr), on_text=None if as_json else show
        )
    except KeyboardInterrupt:
        print("\nStopped.", file=sys.stderr)
        return EXIT_INTERRUPTED
    if as_json:
        print(json.dumps(result.to_json()))
    elif result.success:
        # The answer was printed as it streamed; print it whole only if it was not.
        print("" if "".join(streamed) == result.answer else result.answer)
    else:
        if streamed:
            print()
        print(f"Error: {result.error}", file=sys.stderr)
    return EXIT_OK if result.success else EXIT_FAILED


def _doctor(args: argparse.Namespace) -> int:
    from lca.doctor import diagnose, render

    report = diagnose(args.model, strategy=args.strategy, base_url=args.ollama_url)
    if args.json:
        print(json.dumps(report.to_json(), indent=2))
    else:
        print(f"lca {__version__} doctor")
        print(render(report))
    return EXIT_OK if report.ok else EXIT_FAILED


def _report_links(out: Path, config_file: str | None) -> dict[str, str]:
    """Where the report sits relative to the repository root, and how to rerun it.

    The command is run from the repository root, so paths are relative to it.
    """
    here = Path.cwd().resolve()
    target = out.resolve()
    shown = Path(os.path.relpath(target, here)).as_posix()
    config = config_file or "evals/config.yaml"
    if shown == "docs/evals" and config == "evals/config.yaml":
        command = "make evals"
    else:
        command = f"uv run lca eval run --config {config} --out {shown}"
    return {
        "root": Path(os.path.relpath(here, target)).as_posix(),
        "command": command,
        "results_file": f"{shown}/results.jsonl",
    }


def _write_run(
    path: Path, environment: dict[str, object], config: dict[str, object], config_file: Path
) -> None:
    """Record a run's environment and config beside its results."""
    record = {"environment": environment, "config": config, "config_file": config_file.as_posix()}
    path.write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")


def _eval(args: argparse.Namespace) -> int:
    from lca.evals.report import load_environment, write_report
    from lca.evals.runner import (
        EvalAborted,
        EvalConfig,
        EvalLocked,
        TrialResult,
        describe_environment,
        extends,
        plan,
        read_results,
        results_lock,
        run,
    )
    from lca.evals.tasks import TaskError, load_tasks

    results_path = args.out / "results.jsonl"
    run_path = args.out / "run.json"
    try:
        tasks = load_tasks(args.tasks, getattr(args, "only", []))
    except TaskError as exc:
        print(f"Error: {exc}", file=sys.stderr)
        return EXIT_FAILED
    if args.eval_command == "run":
        config = EvalConfig.load(args.config)
        if args.repeats:
            config = config.model_copy(update={"repeats": args.repeats})
        if args.models:
            config = config.model_copy(
                update={"models": [m for m in config.models if m.name in args.models]}
            )
        args.out.mkdir(parents=True, exist_ok=True)
        wanted = json.loads(json.dumps(config.model_dump()))
        recorded_run = load_environment(run_path)
        done = {r.key for r in read_results(results_path)}
        recorded_config = recorded_run.get("config")
        if done and recorded_config is not None and not extends(recorded_config, wanted):
            print(
                f"Error: {results_path} holds results of another configuration. Delete it, "
                "or choose another folder with --out.",
                file=sys.stderr,
            )
            return EXIT_FAILED
        environment = describe_environment(config)
        if done and recorded_run:
            planned = {trial.key for trial in plan(config, tasks)}
            then = recorded_run.get("environment", {}).get("commit") or "unknown"
            recorded_count = len(done & planned)
            rest = (
                "nothing is left to run" if recorded_count == len(planned) else "only the rest run"
            )
            print(
                f"{recorded_count} of {len(planned)} trials are already recorded in "
                f"{results_path}, at commit {then}; {rest}.",
                file=sys.stderr,
            )
            if then != environment.get("commit"):
                print(
                    f"The code is now at commit {environment.get('commit')}. To measure it, "
                    f"delete {results_path} and run again.",
                    file=sys.stderr,
                )
            if recorded_config not in (None, wanted):
                # The config adds a mode: its trials run now, at today's commit, which
                # each result records. The first run's environment is kept.
                print(
                    "The config adds a mode; its trials are recorded beside the others.",
                    file=sys.stderr,
                )
                _write_run(run_path, recorded_run["environment"], wanted, args.config)
        else:
            _write_run(run_path, environment, wanted, args.config)

        def progress(number: int, total: int, result: TrialResult) -> None:
            verdict = "pass" if result.passed else "FAIL"
            print(
                f"[{number}/{total}] {result.model} {result.strategy}"
                f"{' ask' if result.mode == 'ask' else ''} r{result.repeat} "
                f"{result.task}: {verdict} ({result.steps} steps, {result.seconds:.0f} s)",
                file=sys.stderr,
                flush=True,
            )

        try:
            with results_lock(args.out):
                commit = environment.get("commit")
                for _ in run(config, tasks, results_path, progress=progress, commit=commit):
                    pass
        except (EvalAborted, EvalLocked) as exc:
            print(f"Stopped: {exc}", file=sys.stderr)
            return EXIT_FAILED
        except KeyboardInterrupt:
            print("\nStopped. Finished trials are kept; run again to resume.", file=sys.stderr)
            return EXIT_INTERRUPTED
    recorded = load_environment(run_path)
    results = read_results(results_path)
    if not results:
        print(f"Error: no results in {results_path}", file=sys.stderr)
        return EXIT_FAILED
    known = {task.id for task in tasks}
    report = write_report(
        args.out,
        [r for r in results if r.task in known],
        tasks,
        recorded.get("environment", {}),
        recorded.get("config", {}),
        **_report_links(args.out, recorded.get("config_file")),
    )
    print(f"Report: {report}", file=sys.stderr)
    return EXIT_OK


def main(argv: Sequence[str] | None = None) -> int:
    """Run the ``lca`` command and return its exit code."""
    parser = build_parser()
    args = parser.parse_args(argv)
    defaults = AgentConfig()
    quiet = logging.INFO if args.command == "serve" else logging.WARNING
    logging.basicConfig(
        level=logging.DEBUG if args.verbose else quiet,
        format="%(levelname)s %(name)s: %(message)s",
        stream=sys.stderr,
    )
    if args.command == "serve":
        from lca.server import serve_stdio

        asyncio.run(serve_stdio())
        return EXIT_OK
    if args.command == "doctor":
        return _doctor(args)
    if args.command == "eval":
        return _eval(args)
    try:
        workspace = Workspace(args.workspace)
    except (OSError, SandboxError) as exc:
        parser.error(f"--workspace: {exc}")
    config = AgentConfig(
        model=args.model,
        strategy=args.strategy,
        temperature=args.temperature,
        max_steps=args.max_steps,
        budget=replace(defaults.budget, max_context_tokens=args.context_tokens),
        base_url=args.ollama_url,
        mode=args.mode,
    )
    agent = Agent(workspace, config)

    if args.command == "run":
        context = sys.stdin.read() if args.context_stdin else args.context
        return _run(agent, args.task, context, args.json)

    print(f"lca {__version__} in {workspace.root}. Each line is a new task; 'exit' quits.")
    status = EXIT_OK
    while True:
        try:
            task = input("lca> ").strip()
        except (EOFError, KeyboardInterrupt):
            print()
            return status
        if task.lower() in {"exit", "quit"}:
            return status
        if task:
            status = _run(agent, task, None, as_json=False)
