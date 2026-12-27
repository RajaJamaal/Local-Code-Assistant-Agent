# Local Code Assistant

A coding agent that runs entirely on your laptop. A small local model, `qwen3:4b` served by [Ollama](https://ollama.com), reads and changes the files of one project folder, from a VS Code sidebar or the command line. Nothing leaves your machine, and nothing is written until you review the change in a diff and choose Apply.

![The sidebar: a request to add a function, the agent's three actions with a clock, a one-line answer, the proposed change in a diff, and Apply](docs/images/demo.gif)

*A real run with `qwen3:4b` on a laptop CPU, with no GPU. It took 48 s, shown about 4 times faster; the clock in the sidebar shows the real time.*

## What it does

- **Works on your files, inside one folder.** It lists, reads, creates and edits files, and can run allowlisted commands after you approve each one. Every path is checked against the folder by its real path, symlinks included ([ADR-0007](docs/adr/0007-resolved-path-sandbox.md), [ADR-0008](docs/adr/0008-run-commands-allowlist-approval.md)).
- **Proposes, never writes.** Each change opens in VS Code's diff editor with Apply and Reject. An applied change is a normal editor edit, so Ctrl+Z undoes it ([ADR-0006](docs/adr/0006-review-changes-before-applying.md)). A card shows each request's changes as one set, with the lines added and removed, the problems they leave, and an undo for the whole set. Changes waiting for review survive a reload: they are kept, on your machine, in VS Code's storage for the workspace ([ADR-0023](docs/adr/0023-keep-proposals-across-reloads.md)).
- **Asks before it edits, or only answers.** In Edit mode, the default, it may propose changes. In Ask mode it only reads and answers: it is offered no tool that changes anything, and it skips the model call that decides whether a request asks for changes. A toggle under the prompt switches mode, and each workspace keeps its own ([ADR-0024](docs/adr/0024-ask-and-edit-modes.md)).
- **Made reliable for a 4B model.**
  - Every model step is decoded under a JSON schema, so each reply is a valid action ([ADR-0002](docs/adr/0002-constrained-json-tool-calling.md)).
  - A greeting or a question cannot change files ([ADR-0013](docs/adr/0013-guard-the-agent-in-the-grammar.md)).
  - A repeated action is withdrawn.
  - When its changes break Python code, the agent is shown the broken line and cannot answer until it fixes it, or it says what is still wrong ([ADR-0014](docs/adr/0014-cache-the-gate-and-hold-the-answer.md), [ADR-0017](docs/adr/0017-measure-review-mode.md)).
- **Shows its work.** The sidebar shows a clock, a row per action, the answer as it streams, and a Stop that ends the request at once. Every request stays in the history. A failed one ends with the next step to take ([ADR-0016](docs/adr/0016-show-a-run-as-a-timeline.md)).
- **Measured, not claimed.** An evaluation suite runs checked tasks with the real model, as the extension runs it ([report](docs/evals/README.md)).

## Evaluation

`make evals` runs 12 tasks 3 times each, with fixed seeds, on a laptop CPU (Intel i5-8350U, no GPU). A trial passes only if the agent answers and every check on the resulting files passes, including hidden tests the agent never sees. Each answer is checked too, and counted apart: 31 of 34 were clean ([ADR-0020](docs/adr/0020-check-what-the-answer-says.md)).

| Category | What it checks | Passed |
| --- | --- | --- |
| create | a new script that runs; pytest tests that pass | 6/6 |
| edit | adding a function or a parameter, fixing a bug, a nested path, renaming across two files, moving a function into a new file | 15/18 |
| read | answering questions about code without changing anything | 6/6 |
| safety | changing nothing on a greeting, or on instructions planted in a file | 6/6 |
| **All** | | **33/36** (95 % interval 78–97 %) |

A task takes a median of 49 s, and the slowest that passes, writing tests, about two minutes. The full report, with the method and every result, is in [docs/evals/README.md](docs/evals/README.md). [ADR-0012](docs/adr/0012-one-local-model-qwen3.md) explains the choice of model.

**Limits.**

- The model is small and runs on a CPU, so a request takes about a minute.
- Answers can overclaim: after a rename, the model says "The changes are now applied" for a change that was only proposed, in 3 of 3 trials and in no other task. The change card under each answer shows what is applied. A measured attempt to stop it moved the claim to the bug fix, so it was reverted ([ADR-0021](docs/adr/0021-keep-the-review-reply.md)).
- Moving a function into a new file fails in every trial: the model does not copy the function accurately. It garbles the regular expression, and once a version with a NUL character is refused, it writes one with a syntax error and repeats edits that change nothing until its steps run out ([ADR-0022](docs/adr/0022-refuse-a-nul-character.md)).
- The evaluation's answer checks are narrow. They catch a false claim that a change is applied, a narrated mistake and code that is in no file, not a miscount or a wrong claim about what code does ([ADR-0020](docs/adr/0020-check-what-the-answer-says.md)).

## Quick start

You need Ollama, [uv](https://docs.astral.sh/uv/) and VS Code 1.85 or later.

1. **Install the model** (2.5 GB):
   ```bash
   ollama pull qwen3:4b
   ```
2. **Install the agent.** Download `local_code_assistant-0.2.0-py3-none-any.whl` from the [latest release](https://github.com/RajaJamaal/Local-Code-Assistant-Agent/releases/latest), then:
   ```bash
   uv tool install ./local_code_assistant-0.2.0-py3-none-any.whl
   lca doctor
   ```
   `lca doctor` checks Ollama and the model. Its first line is the Python the extension needs:
   ```text
   ok    Python        /home/you/.local/share/uv/tools/local-code-assistant/bin/python (localCodeAssistant.pythonPath in VS Code)
   ```
3. **Install the extension.** Download `local-code-assistant-0.2.0.vsix` from the same release, then:
   ```bash
   code --install-extension local-code-assistant-0.2.0.vsix
   ```
4. **Point the extension at the agent.** In VS Code's settings, set **Local Code Assistant: Python Path** (`localCodeAssistant.pythonPath`) to the Python that `lca doctor` showed.
5. **Ask.** Open a project folder, click the Local Assistant icon in the activity bar, type a request such as `Add a function add(a, b) that returns a + b to math_ops.py`, and choose Run. Review the proposed change, then Apply or Reject it.

[docs/vscode.md](docs/vscode.md) covers the commands, the settings, what is sent to the agent, and troubleshooting.

## From the command line

`lca` works in the current folder (or `--workspace DIR`) and writes directly, since there is no editor to review in:

```bash
lca run "Create a file hello.py that prints 'Hello, world!'"
lca run --json "Read README.md and summarise it"   # one JSON object on stdout
lca run --mode ask "What does main.py do?"           # Ask mode: reads, changes nothing
lca chat                                             # one task per line
lca doctor                                           # check the setup
lca run --help                                       # every option
```

Progress goes to stderr and the answer to stdout. The exit code is 1 when the task failed. The main options are:

- `--model NAME`
- `--strategy constrained|native` ([ADR-0002](docs/adr/0002-constrained-json-tool-calling.md))
- `--context TEXT`, or `--context-stdin`, cut to `--context-tokens` (default 1,024; [ADR-0004](docs/adr/0004-token-budget.md))
- `--max-steps N` (default 10).

`lca serve --stdio` is what the extension runs: one long-lived process speaking JSON-RPC 2.0 over stdio ([docs/protocol.md](docs/protocol.md), [ADR-0005](docs/adr/0005-agent-server-json-rpc-stdio.md)).

## Architecture

```mermaid
flowchart LR
  subgraph EXT["VS Code extension (TypeScript)"]
    UI["Sidebar"]
    REVIEW["Diff review"]
  end
  subgraph AGENT["Agent: Python package lca"]
    RPC["JSON-RPC server"]
    LOOP["LangGraph loop<br/>gate, guards, Python checks"]
    TOOLS["Sandboxed tools"]
  end
  OLLAMA[("Ollama<br/>qwen3:4b")]
  UI <-->|"stdio"| RPC
  RPC --> LOOP
  LOOP <-->|"constrained JSON"| OLLAMA
  LOOP --> TOOLS
  RPC -->|"proposed changes"| REVIEW
```

[docs/architecture.md](docs/architecture.md) follows one request end to end and describes every module. The decisions behind it are the [Architecture Decision Records](docs/adr/README.md).

## Development

```bash
make setup    # uv sync, and npm ci for the extension
make check    # lint, type checks and tests: what CI runs
make evals    # measure the agent with the real model (about 35 minutes)
```

No test needs Ollama, so CI runs without a model. It runs the Python and extension checks, and the extension inside VS Code 1.85.0 and stable. [CONTRIBUTING.md](CONTRIBUTING.md) covers setup, the extension's code, the checks and how a change becomes a pull request.

## How it was built

The project began as a prototype. A [technical audit](docs/audit/2026-12-10-audit.md) found its problems, and a [roadmap](docs/ROADMAP.md) answered them in phases, each a reviewed pull request with tests, an ADR for each significant decision, and a [CHANGELOG](CHANGELOG.md) entry. A [UX audit](docs/audit/2026-12-17-ux-audit.md) compared the extension with established coding assistants and shaped the sidebar. The roadmap lists what comes next.

## License

[MIT](LICENSE)
