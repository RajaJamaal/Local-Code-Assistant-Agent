"""The ``lca`` command: ``lca run`` for one task, ``lca chat`` for several.

The VS Code extension runs ``python -m lca run --json --context-stdin``. The
answer is the last line on stdout; progress goes to stderr. The exit code is
0 when the task succeeded and 1 when it failed.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import sys
from collections.abc import Callable, Sequence
from dataclasses import replace
from pathlib import Path
from typing import TextIO

from lca import __version__
from lca.agent import STRATEGIES, Agent, AgentConfig, AgentEvent
from lca.agent.models import DEFAULT_MODEL
from lca.sandbox import SandboxError, Workspace

EXIT_OK = 0
EXIT_FAILED = 1
EXIT_INTERRUPTED = 130


def build_parser() -> argparse.ArgumentParser:
    """The command-line parser, with its ``run``, ``chat``, ``serve`` and ``doctor`` subcommands."""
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
