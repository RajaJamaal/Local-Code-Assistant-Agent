#!/usr/bin/env python3
"""
Command-line interface for the LangGraph-powered coding agent.

Supports both LangGraph (LLM-powered) and simple heuristic backends so the tool
can run even when the local LLM isn't available yet.
"""

import argparse
import json
import os
import re
import sys
from collections.abc import Callable
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parents[2]
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

QueryRunner = Callable[[str, str | None], str]
USE_LANGGRAPH_MOCK = os.getenv("LANGGRAPH_AGENT_MOCK", "0") == "1"


def format_response(success: bool, message: str, json_output: bool) -> None:
    """Print response in either JSON or plain text."""
    if json_output:
        payload: dict[str, bool | str] = {"success": success}
        key = "response" if success else "error"
        payload[key] = message
        print(json.dumps(payload))
    else:
        prefix = "✅" if success else "❌"
        print(f"{prefix} {message}")


def run_interactive(
    runner: QueryRunner, json_output: bool, temperature: float, context: str | None
) -> None:
    """Interactive REPL loop for the agent."""
    print("🤖 Local Code Assistant (type 'exit' to quit)")
    while True:
        try:
            user_input = input("You> ").strip()
        except (KeyboardInterrupt, EOFError):
            print("\n👋 Session ended.")
            break

        if not user_input:
            continue
        if user_input.lower() in {"exit", "quit"}:
            print("👋 Goodbye!")
            break

        run_and_report(runner, user_input, context, json_output)


def run_and_report(runner: QueryRunner, query: str, context: str | None, json_output: bool) -> None:
    """Execute a single query and format the response."""
    try:
        response = runner(query, context)
        format_response(True, response, json_output)
    except Exception as exc:  # pragma: no cover - defensive logging
        format_response(False, f"Agent error: {exc}", json_output)


def create_runner(backend: str, model_name: str, temperature: float) -> QueryRunner:
    """Return a callable that executes queries using the requested backend."""
    if backend == "simple":
        return create_simple_runner()

    if USE_LANGGRAPH_MOCK:

        def mock_runner(query: str, _context: str | None) -> str:
            return f"[Mock LangGraph response] {query}"

        return mock_runner

    from src.agent.manager import AgentManager  # Local import to avoid heavy deps during --help

    manager = AgentManager()
    manager.initialize_agent(model_name=model_name, temperature=temperature)

    def langgraph_runner(query: str, context: str | None) -> str:
        return manager.process_query(
            query, context=context, model_name=model_name, temperature=temperature
        )

    return langgraph_runner


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Run the local coding assistant (LangGraph or simple backend)."
    )
    parser.add_argument(
        "command",
        nargs="?",
        help="Single command to execute (omit for interactive mode)",
    )
    parser.add_argument(
        "--backend",
        choices=["langgraph", "simple"],
        default="langgraph",
        help="Select the backend: LangGraph (LLM) or the simple heuristic agent.",
    )
    parser.add_argument(
        "--model",
        default="phi4-mini:3.8b",
        help="Name of the local Ollama model to use (LangGraph backend only).",
    )
    parser.add_argument(
        "--temperature",
        type=float,
        default=0.1,
        help="Sampling temperature for the LangGraph backend.",
    )
    parser.add_argument(
        "--context",
        type=str,
        default=None,
        help="Optional system/context message prepended before the query.",
    )
    parser.add_argument(
        "--context-stdin",
        action="store_true",
        help=(
            "Read the context from standard input instead of --context. Used by the "
            "VS Code extension: a command-line argument is limited in size and visible "
            "to other users in `ps`."
        ),
    )
    parser.add_argument(
        "--json",
        action="store_true",
        help="Return responses as JSON (useful for editor integrations).",
    )
    parser.add_argument(
        "--interactive",
        "-i",
        action="store_true",
        help="Force interactive mode even if a command is provided.",
    )
    args = parser.parse_args(argv)
    if args.context_stdin and args.context is not None:
        parser.error("--context and --context-stdin cannot be used together")
    if args.context_stdin and (args.interactive or not args.command):
        parser.error("--context-stdin needs a single command; interactive mode reads stdin")
    return args


def create_simple_runner() -> QueryRunner:
    """Create a lightweight runner that does not require LangChain."""
    from src.sandbox import SandboxError, Workspace

    def sanitize_path(path: str) -> str:
        return re.sub(r"[^\w\\-_.\\/]", "_", path)

    def read_file(path: str) -> str:
        try:
            return Workspace.current().read_text(path)
        except SandboxError as exc:
            return f"Error: {exc}"
        except FileNotFoundError:
            return f"Error: File '{path}' not found."
        except PermissionError:
            return f"Error: Permission denied reading '{path}'."

    def write_file(path: str, content: str) -> str:
        try:
            Workspace.current().write_text(path, content)
        except SandboxError as exc:
            return f"Error: {exc}"
        return f"Successfully wrote to '{path}'"

    def list_directory(path: str = ".") -> str:
        try:
            entries = Workspace.current().list_dir(path)
        except SandboxError as exc:
            return f"Error: {exc}"
        except FileNotFoundError:
            return f"Error: Directory '{path}' not found."
        except PermissionError:
            return f"Error: Permission denied accessing '{path}'."
        return f"Directory '{path}':\n" + "\n".join(entries)

    def extract_filename(query: str) -> str:
        query_lower = query.lower()
        if "create file" in query_lower:
            segment = query_lower.split("create file", 1)[1].strip()
        elif "called" in query_lower:
            segment = query_lower.split("called", 1)[1].strip()
        elif "named" in query_lower:
            segment = query_lower.split("named", 1)[1].strip()
        elif "file" in query_lower:
            segment = query_lower.split("file", 1)[1].strip()
        else:
            return "output.txt"

        if "with content" in segment:
            segment = segment.split("with content", 1)[0]
        elif "with" in segment:
            segment = segment.split("with", 1)[0]

        filename = segment.split()[0] if segment.split() else "output.txt"
        filename = sanitize_path(filename)
        if not os.path.splitext(filename)[1]:
            filename += ".txt"
        return filename

    def extract_content(query: str) -> str:
        query_lower = query.lower()
        if "with content" in query_lower:
            return query.split("with content", 1)[1].strip(" \"'")
        if "containing" in query_lower:
            return query.split("containing", 1)[1].strip(" \"'")
        return "File created by Local Code Assistant"

    def simple_runner(query: str, context: str | None) -> str:
        if context:
            query = f"{context.strip()}\n\n{query}"
        lower = query.lower()
        if any(keyword in lower for keyword in ["list", "show directory", "ls", "dir"]):
            return list_directory(".")
        if "read file" in lower:
            parts = query.split("read file", 1)[1].strip().split()
            filename = sanitize_path(parts[0]) if parts else "output.txt"
            return read_file(filename)
        if "create" in lower and "file" in lower:
            filename = extract_filename(query)
            content = extract_content(query)
            return write_file(filename, content)
        return (
            "Simple backend can create/list/read files. "
            "Try: 'Create a file called example.txt with content hello'"
        )

    return simple_runner


def main(argv: list[str] | None = None) -> None:
    args = parse_args(argv)
    context = sys.stdin.read() if args.context_stdin else args.context
    runner = create_runner(args.backend, args.model, args.temperature)

    if args.interactive or not args.command:
        run_interactive(runner, args.json, args.temperature, context)
    else:
        run_and_report(runner, args.command, context or None, args.json)


if __name__ == "__main__":
    main()
