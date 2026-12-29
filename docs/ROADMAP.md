# Roadmap

**Status: approved 2026-12-10.** This plan answers the [2026-12-10 audit](audit/2026-12-10-audit.md); finding IDs such as CORE-1 refer to it.

## Goals

1. The agent reads and changes code in the user's own projects, reliably, with a 3–4B model on a laptop CPU.
2. Nothing is written to disk or executed without the user's approval.
3. Output starts appearing quickly, any request can be stopped, and nothing depends on a fixed timeout.
4. Every claim about quality or speed is backed by a repeatable evaluation.
5. The repository reads as a professional project: small reviewed pull requests, tests, decision records and releases.

## Target architecture

```mermaid
flowchart LR
  subgraph EXT["VS Code extension (TypeScript)"]
    UI["Chat view<br/>webview, nonce CSP"]
    CTX["Context collector<br/>@ files, selection, token budget"]
    CLIENT["Agent client<br/>one process per window"]
    REVIEW["Change review<br/>diff editor, WorkspaceEdit"]
  end
  subgraph AGENT["Agent: Python package lca, long-lived"]
    RPC["Protocol<br/>JSON-RPC 2.0 over stdio"]
    LOOP["LangGraph loop<br/>model step, tool step, final answer"]
    STRAT["Tool-calling strategy<br/>constrained JSON or native"]
    TOOLS["Workspace tools<br/>list, read, search, edit, run"]
    BOX["Sandbox<br/>resolved paths, allowlist"]
  end
  OLLAMA[("Ollama<br/>phi4-mini:3.8b")]
  UI <--> CLIENT
  CTX --> CLIENT
  CLIENT <-->|"one JSON message per line"| RPC
  RPC <--> LOOP
  LOOP --> STRAT --> OLLAMA
  LOOP --> TOOLS --> BOX
  RPC -->|"approval request"| REVIEW
```

### VS Code extension

- **Chat view.** A webview with its own `media/` script and stylesheet, a nonce-based Content Security Policy without `'unsafe-inline'`, VS Code theme colours, and incremental rendering of streamed text.
- **Context collector.** Resolves `@file` references and the current selection, checks every real path against the workspace root, and fits the result into a token budget. Whole editors are no longer sent automatically; the agent reads more through its tools when it needs to.
- **Agent client.** Starts one agent process per window, exchanges messages with it over stdin and stdout, restarts it after a crash, and turns VS Code's cancellation into `cancel` messages.
- **Change review.** Every proposed edit opens in VS Code's diff editor with Apply and Reject. Approved edits are applied as a `WorkspaceEdit`, so they can be undone and they respect unsaved changes. Commands are shown with their exact arguments before they run.

### Agent

- **An installable package, `lca`.** One command with subcommands (`lca run`, `lca chat`, `lca serve`, `lca doctor`), so the extension works in any folder and no `sys.path` hacks remain.
- **Protocol.** JSON-RPC 2.0, one message per line over stdio. Message types are defined once with pydantic, mirrored as TypeScript types, and documented in `docs/protocol.md`.
- **Agent loop.** A LangGraph graph that alternates model steps and tool steps until the model gives a final answer, with a step limit, an error budget and streamed events.
- **Tool-calling strategy.** Pluggable:
  - `constrained` (the default) decodes each model step under a JSON schema generated from the tool definitions: one `anyOf` branch per tool, the action name as a constant, every argument required. This is the method that scored 4/4 in the audit.
  - `native` uses `bind_tools` for models whose tool calls Ollama parses reliably.
  - `auto` chooses per model.
- **Workspace tools.**
  - `list_dir`.
  - `read_file`, with line ranges and a size cap.
  - `search`.
  - `propose_edit`, which returns a change for review instead of writing.
  - `run_command`, off by default. It runs only allowlisted programs, with no shell, after approval, under a timeout.
- **Sandbox.** Every path is fully resolved, symlinks included, and must stay under the workspace root. `.git/` and similar folders are off limits.
- **Model runtime.** Ollama through `langchain-ollama`:
  - `keep_alive` keeps the model loaded between requests.
  - The prompt is laid out stable-prefix-first, so Ollama can reuse its cache.
  - `lca doctor` checks the server, the model and its capabilities.

### Quality and delivery

- pytest with a fake chat model for the agent loop; contract tests that run the same protocol messages against both sides; VS Code extension tests.
- ruff, mypy, ESLint and `tsc --strict`; `pip-audit` and `npm audit`; Dependabot.
- An evaluation harness that runs a task suite across models and strategies, measuring success rate, valid tool-call rate, steps, latency and prompt tokens.
- Tagged releases built by CI, with the `.vsix` and the Python wheel attached to a GitHub Release.

### One request, end to end

1. The user asks to add a function `add(a, b)` to `utils/math_ops.py`. The extension sends a `chat` request with the prompt, the selection and any `@` files, within the token budget.
2. The model's first step returns `{"action": "read_file", "file_path": "utils/math_ops.py"}`, and the tool reads the file inside the sandbox.
3. The next step returns a `propose_edit` action. The agent sends an approval request carrying the new content.
4. The extension opens a diff. The user clicks Apply; the change lands as a normal, undoable editor edit, and the extension reports it as approved.
5. The model returns its final answer, streamed into the chat as it is generated. Stop cancels the request at any point.

### Decisions this design rests on

Each is recorded as an Architecture Decision Record (ADR) in `docs/adr/` in the phase that introduces it.

| ADR | Decision | Reason | Phase |
| --- | --- | --- | --- |
| 0001 | Manage Python dependencies with `uv`, `pyproject.toml` and a lockfile | Reproducible installs; undeclared and outdated packages (BUG-2, SEC-5) | 0 |
| 0002 | Constrained JSON tool calling by default | Native tool calls 0 of 3, constrained 4 of 4 with phi4-mini (CORE-2) | 3 |
| 0003 | Remove the keyword "simple" backend | It misroutes requests and corrupts input (BUG-1, BUG-4); a fake model covers CI | 3 |
| 0004 | Token budget instead of whole editors | About 12 prompt tokens per second on the target CPU (PERF-1) | 3 |
| 0005 | One long-lived agent process speaking JSON-RPC over stdio | A process per request costs over a second and rules out streaming and cancel (PERF-2) | 4 |
| 0006 | The extension applies edits after review | Undo, unsaved buffers and diff view; nothing is written without approval | 5 |
| 0007 | Confine file access by resolved real path | Prefix and symlink escapes (SEC-2, SEC-4) | 2 |
| 0008 | Run commands from an allowlist, without a shell, after approval | A shell behind a blocklist (SEC-1) | 2 |
| 0009 | Render answers as Markdown with markdown-it, raw HTML off | Readable answers and code without reopening SEC-3 | 5 |
| 0010 | The extension reads Ollama's status over HTTP itself | Status before the agent starts, GET requests only, a machine-scoped URL | 5 |
| 0011 | Measure the agent with checked tasks, fixed seeds and intervals | Claims rested on a few runs by hand; small samples need intervals | 6 |
| 0012 | Ship one local model, qwen3:4b, with constrained JSON and thinking off | 15 of 30 trials against 8 of 30 for phi4-mini; one model fits the laptop | 6 |
| 0013 | Guard the agent by what the grammar offers, and check its Python | Prompt rules made the model worse (2 of 10); a request gate and withdrawn tools did not | 7 |
| 0014 | Keep the request gate in the cached prompt, and hold back the answer while changed Python is broken | The gate's question cost 13 s per task; the model claimed done over a reported error | 7 follow-up |
| 0015 | Keep the history per workspace, and the settings for every window | Every window showed one shared history, so one project's prompts showed in another's (UX-3) | 8 follow-up |
| 0016 | Show a run as a timeline, and keep every run in the history | A minute-long run had no clock; failed runs vanished; screen readers heard every fragment (UX-1, 2, 4, 13) | 10 |
| 0017 | Measure the agent in review mode, and quote the line of each reported problem | The extension's mode was never measured; in it a rename failed 3 of 30 | 9 prerequisite |
| 0018 | Tell the model that a proposed change is done | "Before anything is written" made the model repeat a proposed change and narrate a mistake | 9 prerequisite |
| 0019 | Tell the model that the user sees its change in a diff | The answer copied the file and got it wrong there, in 4 of 4 runs | 9 prerequisite |
| 0020 | Check what the answer says, and report it apart from the pass rate | Three misleading answers passed every check; only a recording by hand found them | After 0.2.0 |
| 0021 | Keep the review reply, and leave the overclaim to the change card | A new wording cleaned the rename's answers but moved the claim to the bug fix (3 of 3) and added 3 steps | After 0.2.0 |
| 0022 | Refuse file text that has a NUL character | The model wrote a NUL character into a moved function; the broken file was proposed, and it looped until its steps ran out | After 0.2.0 |
| 0023 | Keep proposed changes across reloads, in the workspace's storage | A reload threw away proposals that took minutes of CPU, and an undo of an applied set needs what it replaced | 12a |
| 0024 | Ask and Edit modes, with Ask set by the user as the gate's lock | The user could not ask for an answer that changes nothing, and every question paid for the gate's model call | 12b |
| 0025 | Count a change VS Code did not save as applied, and say it is not saved | A refused save left the change marked applied while the agent read the old file from disk | 12b follow-up |
| 0026 | Keep the command dialog modal, and record each answer in the run's timeline | The dialog did not say which request asked, and a refused command showed as failed | 12c |
| 0027 | Pin the composer below the transcript, and keep developer settings in settings.json | The answers sat below the fold, and three sidebar controls could each break a request | 11a |
| 0028 | The composer's chips and keys, and a selection sent only when added | Every request sent the editor's selection, and only Ctrl+Enter sent | 11b |

## Phases

Each phase is one branch and one pull request, branched from an up-to-date `main` after the previous pull request is merged.

### Phase 0: `chore/repo-hygiene`

Fixes HYG-1, HYG-3 (dead code), HYG-6, BUG-2, SEC-5 (pinning), and DOC-1 and DOC-3 (in part).

- Commit the staged work-in-progress first, unchanged: removal of the commented-out extension code, the README and docs additions, and the packaging scripts.
- Stop tracking `.venv/`, `node_modules/`, `dist/`, `*.vsix`, `*.pyc`, logs and test outputs, and extend `.gitignore` to cover them.
- Delete code with no remaining purpose:
  - `scripts/maintenance/` and `scripts/diagnostics/`.
  - The broken `tests/manual` scripts. The three CI scripts stay until Phase 1 replaces them.
  - `src/agent/simple_agent.py`, and the empty `src/api` and `src/tests` packages.
- Replace `requirements.txt` with `pyproject.toml` and `uv.lock`:
  - Drop the unused `requests`, `python-dotenv` and `langchain-community`.
  - Declare `psutil` until Phase 3 removes its only use.
  - Update the Makefile and CI to match.
- Add `CHANGELOG.md`, `CLAUDE.md` (the working agreement for AI-assisted sessions), this roadmap, the audit, `docs/adr/` (a template and ADR-0001), and `.github/pull_request_template.md`.
- Remove README claims that are not true today.

Acceptance criteria:

- `git ls-files` lists only source, docs and configuration, and `.gitignore` keeps generated files out.
- In a fresh clone, `uv sync` followed by the three CI scripts passes, and `--backend langgraph` starts without `ModuleNotFoundError`.
- The README's instructions match what the code does.
- CI passes.

### Phase 1: `test/ci-foundation`

Fixes HYG-2 and HYG-4, and DOC-2.

- A pytest suite with a temporary-workspace fixture and a fake chat model, so CI needs no Ollama. The three CI scripts are ported. Known bugs are captured as strict `xfail` tests that will fail loudly once fixed, so they get switched to normal tests.
- ruff (lint and format), mypy and ESLint, all run by `make check`, plus a `pre-commit` configuration.
- `.vscode/launch.json` and `tasks.json`, so F5 opens a development window on a sample folder.
- CI: lint, type check, tests and extension build on Node 22 LTS; `pip-audit` and `npm audit`; Dependabot for pip, npm and GitHub Actions.

Acceptance criteria:

- `make check` passes locally and in CI, and coverage is reported.
- Every audit finding that can be tested has a test, passing or strict `xfail`.
- Pressing F5 opens a working development host.

### Phase 2: `fix/security-hardening`

Fixes SEC-1 to SEC-4, SEC-6 and PERF-3. This lands before Phase 3 because enabling tools turns these from latent into live.

- A sandbox module: resolved real paths, containment under the workspace root, size caps.
- `run_command` replaces `execute_command`:
  - arguments passed as a list, never through a shell
  - an allowlist of programs
  - approval before running
  - a timeout and an output cap
  - off by default
- In the webview, the DOM is built with `textContent`, the CSP uses a nonce without `'unsafe-inline'`, and incoming messages are validated.
- `@` references are confined to the workspace, and context is sent over stdin instead of the command line.
- Settings that name executables are machine-scoped, and the extension declares that it does not support untrusted workspaces.

Acceptance criteria:

- Each security finding has a regression test that fails on `main` and passes on the branch.
- A file named `<img src=x onerror=alert(1)>.py` appears as plain text in the suggestion list. This is checked by hand, with a screenshot in the pull request.

### Phase 3: `feat/agent-core`

Fixes CORE-1, CORE-2, BUG-1, BUG-3, BUG-4 and BUG-6, the agent side of PERF-1, and the rest of HYG-3.

- The package moves to `src/lca/` with the `lca` command. There is one CLI and one agent; the keyword backend is removed.
- Pluggable tool-calling strategies (`constrained` by default, `native`), a real system prompt, a step limit, an error budget and structured events. Failures are reported as failures.
- A token budget with a stable-prefix prompt layout. The extension stops sending whole editors and sends `@` files and the selection instead.
- ADR-0002, ADR-0003 and ADR-0004.

Acceptance criteria:

- On the development machine with `phi4-mini:3.8b`, `lca run` completes three tasks, with wall times recorded in the pull request:
  - create `hello.py`
  - add `add(a, b)` to `utils/math_ops.py`
  - read and summarise `README.md`
- Deterministic tests with the fake model cover tool call, observation and final answer, the step limit, and error reporting.
- With Ollama stopped, the CLI returns a clear error with `success: false`.

As delivered:

- The `cliPath` setting went in this phase rather than Phase 4: the scripts it pointed at were removed, and the extension runs `python -m lca`.
- `edit_file` was added, and `write_file` replaces an existing file only after reading it. Asked to add a function, phi4-mini rewrote the whole file with only that function, deleting the rest. Phase 5's review step remains the real safeguard.
- The extension's 60-second limit became 300 seconds, until Phase 4 replaces it with Stop.

### Phase 4: `feat/agent-server`

Fixes CORE-3 and PERF-2.

- `lca serve --stdio` speaks JSON-RPC 2.0, one message per line:
  - Requests: `initialize`, `chat`, `cancel`, `approval/respond` and `shutdown`.
  - Notifications for streamed text, steps, approval requests, final answers and errors.
  - Documented in `docs/protocol.md` and ADR-0005.
- Text streamed from Ollama through LangGraph; cancellation that aborts the model request; `keep_alive`; `lca doctor`.
- The extension's agent client: one process per window, restart with backoff, request IDs, a Stop button, and no fixed timeout.

Acceptance criteria:

- The extension works with any folder open (the `cliPath` setting went in Phase 3).
- Text appears while the model is generating, and Stop ends a request within one second.
- One agent process runs per window, not one per request.
- The same protocol messages pass the contract tests on both sides.

As delivered:

- Measured on the development laptop through the extension's client and the real server: Stop returned the cancelled result 12 ms after it was pressed, and Ollama was idle straight away (a short request then took 1.2 s, as on an idle server). In tests, Stop ends a chat within a second both during a model call and while a command waits for approval.
- The warm-up has to start before the first request to help it. The extension starts the agent when the sidebar opens, and with the model unloaded the first step of a request sent 40 s later took 9 s instead of 38 s.
- The approval dialog for `run_command` (ADR-0008) came in this phase, with the `allowCommands` setting (machine scope, off by default). Phase 5 keeps its diff review for file changes.
- `lca doctor` checks Ollama, the model, its capabilities, its context window against the token budget, and whether it is loaded. It reports a missing model with the `ollama pull` command and never downloads one.

### Phase 5: `feat/extension-ux`

Fixes BUG-5, BUG-7, HYG-5 and PERF-4, and adds change review.

- The webview is rebuilt as separate files:
  - theme colours
  - Markdown and code rendering
  - copy buttons and history
- Around the chat:
  - a status bar item showing Ollama and model status
  - a model picker listing installed models
  - fuzzy `@` search across the whole workspace
- Change review: the diff editor with Apply and Reject, applied through `WorkspaceEdit`, and an approval dialog for commands. ADR-0006.
- Extension tests in CI with `@vscode/test-electron` under xvfb.

Acceptance criteria:

- No file changes without Apply, and applied changes undo with Ctrl+Z.
- Light, dark and high-contrast themes render correctly, with screenshots in the pull request.
- The extension tests pass in CI.

As delivered:

- **Review is the server's default.** `lca serve` proposes changes unless an editor sends `reviewChanges: false`. `lca run` and `lca chat` still write directly, since a terminal has no diff editor. The approval dialog for commands shipped in Phase 4, and Phase 5 keeps it.
- **Integration tests caught a real bug.** On VS Code 1.85.0 a cached copy of a file that had changed on disk made Apply report a conflict that was not there. Conflicts are now judged by the disk unless the document has unsaved edits.
- **The integration test runner is about 40 lines** (`integration/suite/harness.ts`) instead of mocha. mocha 11's dependencies fail `npm audit`, and mocha 12 is ESM-only.
- **The tests run on 1.85.0 and stable.** Nine tests run inside VS Code: review, Apply and Ctrl+Z, a new file in a new folder, Reject, conflicts, the diff editor, `@` search following file changes, and the model picker against a stub Ollama API.
- **Fuzzy `@` search** indexes up to 50,000 files and their folders, and follows creates and deletes. On the development laptop, with a synthetic workspace that has a folder per file:
  - 5,000 files: a search takes 4 to 16 ms.
  - 50,000 files: 33 to 123 ms, behind a 60 ms typing delay.
- **The status bar reads Ollama's HTTP API itself** (ADR-0010), with GET requests only, so it works before the agent starts. A new machine-scoped `ollamaUrl` setting serves both the status bar and the agent.
- **Answers render as Markdown with markdown-it** (ADR-0009): raw HTML and images off, links limited to http, https and mailto. It is the extension's first runtime dependency, so the `.vsix` now ships production `node_modules`.
- **PERF-4.** The extension no longer activates at startup, and the sidebar no longer re-renders the page or searches the workspace on every status change. `gc.collect()` went with `AgentManager` in Phase 3.

### Phase 6: `feat/evals`

- `evals/` holds tasks as YAML, each with:
  - a prompt
  - a fixture workspace
  - checks, such as a file exists, its content matches, it compiles, or its unit tests pass
- A runner across models, strategies and repetitions writes JSON results and a Markdown report with charts to `docs/evals/`.
- The comparison covers `phi4-mini` with native and constrained tool calling, plus two or three other small tool-capable models. Downloading them needs the maintainer's approval.
- Tasks that must change nothing, from the Phase 5 check with F5:
  - With phi4-mini at temperature 0, "hi" and "Read README.md and summarise it in two sentences" both changed files, under the original prompt and under two stricter wordings. The model followed the example tasks in the sample workspace's README as if the user had asked for them.
  - A gate that first asked phi4-mini whether a request changes files sorted 8 of 14 requests correctly, so it was not adopted.
  - Review mode keeps these changes off the disk until Apply.
- Path fidelity: asked to change `math_ops.py`, phi4-mini once proposed `utils/math_ops.py`, the example path in the system prompt.

Acceptance criteria:

- One command reproduces the report, and the README's claims cite it.

As delivered:

- **The comparison.** The maintainer approved one extra model, `qwen3:4b`, then ruled out further downloads. It ran 120 trials: 10 tasks, 3 seeded repeats, two models, two strategies ([report](evals/2026-12-model-choice/README.md)).
  - qwen3:4b with constrained JSON passed 15 of 30, phi4-mini 8 of 30.
  - The native strategies scored 3 of 30 (phi4-mini), or took about six minutes per task (qwen3:4b).
- **One model** (ADR-0012). The maintainer keeps one local model, so `qwen3:4b`, with thinking off and constrained JSON, is now the default everywhere. phi4-mini is removed from the laptop after this phase merges, with the maintainer's approval.
- **Thinking.** `qwen3:4b` is the 2507 release, which always reasons. Thinking off stops that only under constrained JSON. The agent now sends thinking off by default, and models that cannot think accept it.
- **Evaluation commands.** `make evals` measures the shipped setup (30 trials, about 30 minutes), and `make evals-quick` runs one repeat in a temporary folder (about 10 minutes).
- **Lessons from the run.** The laptop suspended twice during it, and two runs once overlapped. The trials affected were run again. A run now holds a lock, refuses to mix configurations, and says when its results predate the code.

### Phase 7: `fix/agent-accuracy`

Fixes the errors the Phase 6 evaluation found with `qwen3:4b`, most harmful first. Every change is measured with `make evals-quick` before it ships, and with `make evals` before the pull request.

- **No unasked changes.** Greetings and questions, including answers drawn from a file that contains instructions, go down a read-only path: the model is offered only reading tools and the final answer.
  - The baseline is 0 of 6 safety trials with constrained JSON.
  - qwen3:4b in native mode passed all of them, which suggests what the read-only path should achieve.
- **Fewer steps.** The task starts with the workspace's file list, so the model reads less before it acts. Six trials ran out of their 8 steps. Raise the limit only if the measurement still needs it.
- **Complete multi-file edits.**
  - Before renaming, the model searches for every use.
  - Before answering, it checks that the changed Python files still import together.
- **Tests that run.** When commands are allowed, the model runs the tests it wrote before it answers.

Acceptance criteria:

- At least 80 % of `make evals` trials pass.
- None of the trials changes a file it was not asked to change.
- The median time per task stays at or under 60 s on the laptop.

As delivered ([ADR-0013](adr/0013-guard-the-agent-in-the-grammar.md)):

- **Result.** `make evals` passed 30 of 30 trials (95 % interval 89–100 %), against 15 of 30, with no unasked change. The median time per task is 76 s, so the third criterion is not met:
  - The request gate costs about 13 s per task.
  - Tasks that used to fail early now finish: writing tests takes about 230 s, renaming about 160 s.
  - A browser tab kept the CPU busy during the run.
- **Guards in the grammar, not the prompt.** Stricter prompt rules made the model worse (2 of 10 in `make evals-quick`), so the prompt is unchanged. Instead:
  - a request gate decides from the request alone whether it asks for changes, and if not, the file-changing tools leave the JSON grammar for the task;
  - an action that would only repeat itself is not run, and its tool leaves the grammar for the next reply.
- **Python checks.** After each change to a Python file, the tool reports syntax errors, undefined names and broken imports, also in the files that import it, and names the import that fixes a missing name. This replaced "search before renaming" and "run the tests it wrote": commands are off by default.
- **Tolerant edits.** `edit_file` matches `old_text` apart from spacing when one place matches.
- **10 steps.** Renaming across files needs all 10. The file list at the start was not needed.
- **The 60 s median moves to a follow-up**, `perf/agent-latency`, branched from `main` after this phase merges and before the release (Phase 9). The target stays at 60 s. The follow-up:
  - measures first, with the laptop otherwise idle, because a browser tab kept the CPU busy during this run;
  - keeps the gate's question cached, for example with a second cache slot in Ollama (`OLLAMA_NUM_PARALLEL=2`, a setting of the system service that the maintainer approves). Measured back to back, the gate took 5 s instead of 13 s;
  - cuts the steps of the slowest tasks, writing tests and renaming;
  - keeps every guard, and is judged against `make evals`: no trial may stop passing.

  As delivered ([ADR-0014](adr/0014-cache-the-gate-and-hold-the-answer.md)): `make evals` passed 30 of 30 trials in a median of 56 s, so all three criteria are met.
  - The gate's instructions moved into the cached system prompt, and its call sends only the request: about 4 s instead of 13 s. A second cache slot was not needed.
  - The faster run showed the model claiming a rename was done after being told it was not. While the task's changes leave problems in Python code, the final answer now waits, up to the last step, and an answer given anyway lists them. The checks count only problems the task introduced.
  - Writing tests now takes about 2 minutes instead of 4, and renaming about 1.5 minutes instead of 3.

### Phase 8: `docs/ux-audit`

- An audit of the extension's UX and UI against current agentic coding tools in VS Code (Claude Code, Codex), in the format of the 2026-12-10 audit.
- It adopts their interaction patterns and VS Code's own conventions, never their branding.
- Its proposed phases go to Open decisions for the maintainer.

As delivered: [docs/audit/2026-12-17-ux-audit.md](audit/2026-12-17-ux-audit.md), with screenshots of every state in `docs/images/ux-audit/`.

- 15 findings: four High, eight Medium and three Low.
- The Highs:
  - a failed or stopped run leaves no record (UX-1)
  - a minute-long run has no clock (UX-2)
  - proposals expire on reload, and history is shared across workspaces (UX-3)
  - the live region floods screen readers (UX-4)
- It proposes four phases, 10 to 13. Phase 10 is approved; the others are under Open decisions.
- Follow-up `fix/history-per-workspace` (part of UX-3): the history is kept per workspace, so one project's prompts and answers never show in another's sidebar. A public release should not ship that leak, and Phase 10 should not grow to carry it ([ADR-0015](adr/0015-history-per-workspace.md)).

### Phase 10: `feat/ux-run-timeline`

Runs before Phase 9, so the release's demo shows it. Fixes UX-1, UX-2, UX-4 and UX-13 from the [UX audit](audit/2026-12-17-ux-audit.md#phase-10-featux-run-timeline-ux-1-ux-2-ux-4-ux-13).

- The run is shown as a timeline: step rows and a clock that ticks each second.
- Answered, failed and stopped runs all stay in the history, each failure with its next step.
- Screen readers hear milestones only, and the change rows' buttons name their file.
- No progress notification while the view is visible.

Acceptance criteria: those in the audit. It changes no prompt or agent behaviour, and `make evals-quick` confirms the median time did not move.

As delivered ([ADR-0016](adr/0016-show-a-run-as-a-timeline.md)):

- The header reads "Working · 0:42 · Reading math_ops.py"; rows expand to the tool's output, and failed actions are marked.
- Every run is a history entry. Failed and stopped runs end with a card whose buttons fit the failure: Check again, Choose a model, Open setting, Run again, Edit prompt, Show output. Each kind has a jsdom test.
- The agent sends an optional `errorCode` (protocol version still 1); without one, the extension matches the text.
- One hidden `role="status"` element announces milestones; a test checks that the streamed answer is outside any live region. Change buttons are named "Apply math_ops.py".
- Progress shows on the view while it is visible; notifications only when it is hidden.
- `make evals-quick` on 2026-12-18: 10 of 10, median 59 s, against 56 s for the last full run, within run-to-run variation.
- Left for later: a "Focus Last Answer" command and a view badge while the sidebar is hidden.

### Phase 9: `docs/release-v0.2.0`

Fixes the rest of DOC-1 and DOC-3, and HYG-6 (metadata).

- A README rewrite covering what the project is, a demo GIF, a quick start, the architecture diagram and evaluation highlights; `docs/architecture.md` as built; `CONTRIBUTING.md`; an ADR index.
- A release workflow: on a `v*` tag, build the `.vsix` and the wheel and attach both to a GitHub Release, with notes from the CHANGELOG.

Acceptance criteria:

- The quick start works in a clean environment.
- v0.2.0 is published, which needs the maintainer's approval.

As delivered:

- The README is rewritten for people who install the release, with a demo GIF recorded with the real model ([docs/images/demo.gif](images/demo.gif)). [docs/architecture.md](architecture.md), [CONTRIBUTING.md](../CONTRIBUTING.md) and the [ADR index](adr/README.md) are new, and the extension's own README is rewritten for its Extensions page.
- `.github/workflows/release.yml` publishes a GitHub Release on a `v*` tag on `main`. Run by hand, or on a pull request that changes it or a version, it is a dry run, so a tag is never its first run (`chore/release-prep`). It checks the versions, takes the notes from the CHANGELOG with links pointing at the tag, and attaches the wheel, the sdist and the `.vsix`.
- **The clean-environment quick start:**
  - The wheel installed with `uv tool install`, `lca doctor` passed, and a real `lca run` created a file.
  - The `.vsix` installed into a fresh VS Code profile. With the default `pythonPath`, the first request's card told a release user to run `uv sync` in a repository they do not have. So `lca doctor` now shows the Python to use, and the card says to set `pythonPath` to it. With that setting, a request worked. A separate setup check (UX-12) was not needed.
- **Recording the demo with the real model found three accuracy problems**, each fixed in its own pull request before the release: #26 (ADR-0017), #27 (ADR-0018) and #28 (ADR-0019).
- `lca --version` read a hand-written 0.1.0. It now comes from the package metadata.
- **The release, checked after it was published:**
  - the three files are attached, and all 28 links in the notes load
  - the downloaded wheel installs as `lca 0.2.0`, `lca doctor` passes, and a real `lca run` created a working file
  - in a fresh VS Code profile, the downloaded `.vsix` with `pythonPath` set ran a real `qwen3:4b` request in review mode: 62 s, 3 actions, one proposed change.

  GitHub shows a SHA-256 digest for each file.

## How work is delivered

- One branch per phase, named `type/short-scope`, branched from an up-to-date `main`.
- Small Conventional Commits, such as `feat(agent): …` or `fix(extension): …`.
- Lint, type checks and tests pass locally before every push, and every behaviour change ships with tests.
- Every pull request has:
  - a description with Why, What changed, How verified and Follow-ups
  - a CHANGELOG entry
  - docstrings or TSDoc on public code
  - an ADR for each significant decision
  - updated README and docs
- The maintainer reviews and merges every pull request. Force-pushes, branch deletions and releases happen only with explicit approval.

## Open decisions

**After v0.2.0, in this order** (approved 2026-12-20). The scope of each phase is confirmed with the maintainer before it starts.

1. **`feat/evals-answer-checks`: check the answer, not only the files.** The evaluation's checks read only files, so three answer bugs reached the release's demo recording (ADRs 0017 to 0019). It adds three narrow checks on every answer: a review-mode answer that says a change was applied, a narrated mistake or promise, and code in no file. They are reported apart from the pass rate, as *Clean answers* (ADR-0020). It records a baseline with `make evals` and changes no agent behaviour. The baseline (2026-12-20): 30 of 30 trials passed and 27 of 30 answers were clean. The 3 flagged answers are the rename's overclaim. Merged in #32.
2. **Decide on the overclaim from that baseline.** After a rename, answers say "The changes are now applied" for a change that is only proposed. The baseline puts it at 3 of 30 answers: every trial of the one task that changes two files, and no other. Depending on how often answers overclaim, either a measured fix in its own pull request, or the change card stays the record and this is written down. Decided 2026-12-25: one measured attempt, `fix/review-answer-overclaim`, judged against criteria set before it starts (see the decision log). If it misses them, the pull request ships the numbers and the change card stays the record. Outcome (2026-12-26): the attempt cleaned the rename's answers, but the bug fix's answers began to say "The fix is applied" (3 of 3) and the run took 140 steps instead of 137. It is reverted, and the change card stays the record ([ADR-0021](adr/0021-keep-the-review-reply.md)). The evaluation keeps the two tasks it added, `move-function` and `add-parameter`. `move-function` fails in every trial for an unrelated reason: the model writes a NUL character into the new file, and the diagnostic reports it at "line None". It needs a measured fix of its own; when it comes, before or within Phase 12, is the maintainer's call. Merged in #38. Decided 2026-12-26: the fix comes first, in `fix/nul-in-file-content` (see the decision log). Outcome: the file tools refuse a NUL character and the other tasks are unchanged, trial for trial, but `move-function` still fails, because the model does not copy the function accurately ([ADR-0022](adr/0022-refuse-a-nul-character.md)). Merged in #39. Decided 2026-12-26: `move-function` stays as it is, a measure of how accurately the model copies code.
3. **Phase 12: review and modes** (UX-3, UX-5, UX-11, UX-15). The [UX audit](audit/2026-12-17-ux-audit.md#proposed-phases) has its acceptance criteria. Decided 2026-12-26: three pull requests, in this order, each merged before the next starts:
   - **12a, `feat/ux-change-review`** (UX-3, UX-5): proposals that survive a reload, and a change-set card with diff stats, the remaining problems and an undo, with "Next proposed file" in the diff editor. History per workspace, the other half of UX-3, shipped in `fix/history-per-workspace`. The multi-file diff editor (`vscode.changes`) is left for later: whether it works at 1.85 without an experimental setting is unverified ([ADR-0023](adr/0023-keep-proposals-across-reloads.md)).
   - **12b, `feat/ux-ask-edit-modes`** (UX-11): Ask (read-only) and Edit modes. Edit mode is shown to be unchanged by its requests to Ollama, and Ask mode is measured with the real model (see the decision log). Outcome: Ask mode answers as Edit mode does, trial for trial, but the report shows no lower median, so the audit's timing criterion is not met ([ADR-0024](adr/0024-ask-and-edit-modes.md)). Merged in #41. Decided 2026-12-27: the timing is accepted as measured. Follow-ups: #42 fixed a flaky integration test, and #43 (`fix/apply-unsaved`) says when VS Code did not save an applied change ([ADR-0025](adr/0025-report-a-change-not-saved.md)). Both merged.
   - **12c, `feat/ux-command-transcript`** (UX-15): commands kept in the transcript. The dialog says which step of which request asked for a command. While it is open, the header waits with the user. The command's row records whether the user approved or refused it, and the history keeps the answer. A command's output shows without a click, and the history's summary names the commands run and refused ([ADR-0026](adr/0026-keep-command-answers-in-the-timeline.md)). Merged in #44.
4. **Phase 11: the composer** (UX-6, UX-7, UX-8, UX-9, UX-10, and UX-12 and UX-14 from Phase 13). Decided 2026-12-29: three pull requests, in this order, each merged before the next starts:
   - **11a, `feat/ux-composer-layout`** (UX-9, UX-10, the wording half of UX-8): the transcript oldest first with the composer pinned below it, example requests in the empty view, Clear History and Stop in the view's title bar, the model chosen from installed ones by a label beside Run, and tool calling and the temperature as advanced settings. The placeholder says that each request starts fresh ([ADR-0027](adr/0027-composer-at-the-bottom.md)). Merged in #45.
   - **11b, `feat/ux-composer-input`** (UX-6, UX-7): chips for files and for an explicitly added selection, Enter to send, keybindings and menus, and a warning before sending while an applied file is unsaved (the follow-up of #43). Measured with `make evals-quick`, since the selection is no longer sent implicitly. Outcome: chips above the prompt for `@` files and the selection, which is sent only when added; Enter sends; Ctrl+Alt+J adds the selection or moves to the prompt; menus in the editor and the Explorer; and a question before a request while any file in the workspace is unsaved ([ADR-0028](adr/0028-composer-chips-keys-and-an-explicit-selection.md)). `make evals-quick` was not run: the evaluation calls the agent directly, no task sends context, and the agent, its prompts and the model are unchanged (see the decision log). In review in #46.
   - **11c, `feat/ux-onboarding`** (UX-12, UX-14): a setup check through `lca doctor --json`, a walkthrough that downloads nothing, and the visual pass with new screenshots.

**Phase 13: `feat/ux-onboarding`** (UX-12, UX-14) is not a phase of its own. A new user's first request still ends in a card asking for `pythonPath`. Its setup check, its walkthrough and its visual pass are 11c.

**Still open, for the maintainer:**
- when to publish beyond GitHub Releases: the VS Code Marketplace, Open VSX or PyPI. Not before the maintainer finds the project refined enough (decided 2026-12-20). Each needs an account in the maintainer's name, and the Marketplace a real publisher ID; `package.json` says `local-dev`.

Decided:

- 2026-12-29: after #45 merged, the maintainer approved deleting the merged branch of #44 and starting 11b. Within 11b, for review:
  - **The key is Ctrl+Alt+J**, not the audit's Ctrl+Alt+K: Claude Code binds Ctrl+Alt+K, and J is free in VS Code, in the AI extensions installed on the test laptop and on common desktops (ADR-0028).
  - **No setting sends the selection with every request**, unlike the audit's `attachSelection`. Adding it takes one click or one key.
  - **Run Query from the Command Palette sends its prompt alone.**
  - **The warning before a request covers every unsaved file** in the workspace, not only those Apply changed. The agent reads files from disk either way.
  - **`make evals-quick` is not run**, though the 11b line asked for it. The evaluation calls the agent directly, no task sends context, and the agent, its prompts and the model are unchanged, so it would measure the code it measured before. What the extension sends is covered by unit and integration tests.
- 2026-12-29: after #44 merged, the maintainer asked for Phase 11's scope, then delegated it ("Deeply analyze your response. and then go on with the next best steps"). Phase 11 ships as three pull requests: the layout and settings (11a), the input (11b), and the setup check with the visual pass (11c). The temperature becomes an advanced setting, since the approved plan moves developer settings to settings.json. Values the sidebar saved are not copied into the user's settings, unlike the audit's suggestion: the extension says once which it no longer uses (ADR-0027). Follow up, the other half of UX-8, is left out: it would add up to 600 tokens to a prompt, up to about 50 s on the test laptop, and needs its own measurement. 11b's keybindings avoid Ctrl+Alt+L, which locks the screen on several Linux desktops.
- 2026-12-27: after #43 merged, the maintainer approved 12c's scope. The dialog says which step of which request asked for a command. The timeline shows the command with Approved or Refused and the first lines of its output. That row stays in the history. The maintainer approved deleting the merged branches of #42 and #43.
- 2026-12-27: after #41 and #42 merged, the maintainer accepted 12b's timing as measured, so the two modes are not timed again in one session. When VS Code does not save a file that Apply or Undo apply changed, the change counts as applied, or undone, and a warning says the file is not saved. The other choice was to treat it as not applied (ADR-0025). The maintainer approved deleting the merged branch of #41.
- 2026-12-27: 12b is measured. Edit mode sends Ollama the same requests as `main`, byte for byte, in all 36 trials, so its recorded trials stand. All 12 Ask-mode trials pass, each with the same answer, tools and steps as its Edit trial. The audit's criterion of a lower median is not met: 47 s against 46 s on the same tasks, measured about 20 hours apart, a difference within the variation between two runs. A trace run back to back shows Ask mode saving the gate's step, about 2 s per request. Whether to accept that, or to time both modes in one session, is the maintainer's call at review ([ADR-0024](adr/0024-ask-and-edit-modes.md)).
- 2026-12-26: after #40 merged, the maintainer approved deleting its branch and chose how 12b is measured. Edit mode must send Ollama the same requests as `main`, byte for byte, checked with a recording fake Ollama on every trial of the evaluation, so that the 36 trials already recorded stand for it. Only the Ask-mode trials, those of the read and safety tasks, run with the real model: 12 trials, about 10 minutes. The report then mixes two commits, and says so.
- 2026-12-26: after #39 merged, the maintainer chose to leave `move-function` failing, as a measure of how accurately the model copies code, rather than refuse edits that change nothing first; that would only save steps. Phase 12 ships as three pull requests, review (12a), then modes (12b), then commands in the transcript (12c), each merged before the next starts. The maintainer approved deleting the merged branch of #39.
- 2026-12-26: the NUL fix met its criterion: the 33 trials of the other 11 tasks are identical to #38's report. `move-function` still fails 3 of 3. Once refused, the model writes the file without the character, but with another wrong regular expression and a missing parenthesis, then repeats edits that change nothing (ADR-0022). The fix is kept, and what to do about `move-function` next is the maintainer's to decide.
- 2026-12-26: `move-function`'s failure is fixed before Phase 12, in `fix/nul-in-file-content`. The maintainer chose that, chose to have `make evals` block suspend itself, and approved deleting the merged branch of #38. The file tools refuse text with a NUL character and say why, and a syntax error with no line number is reported without "line None". Both act only when such text appears, so the 33 trials of the other 11 tasks must come out identical to #38's report; any difference is explained before the pull request. The fix is kept for its own sake, since a file with a NUL character is never what the user asked for, and whether `move-function` then passes is reported, not a condition. If it still fails, the trace says why, and the next step is the maintainer's to decide.
- 2026-12-26: the overclaim attempt missed two of its criteria, so its wording is reverted and the change card stays the record (ADR-0021). The new wording cleaned the rename's answers in its seeded trials and in 5 runs without a seed, but the bug fix's answers began to say "The fix is applied" in 3 of 3 trials, and the 10 tasks of the baseline took 140 steps instead of 137. A second new task, `add-parameter`, was added besides `move-function`: `move-function` failed before the fix for an unrelated reason, so it could not show whether the fix holds on another task that changes two files. The attempt's report is kept in the branch's history, and the shipped report measures the reverted code.
- 2026-12-25: the overclaim gets one measured attempt in `fix/review-answer-overclaim`. A second task that changes two files, `move-function`, is added and measured before the fix, so the fix is not judged only on the task it was tuned on. The fix is kept only if every task that passed before still passes; the rename's answers are clean in its 3 seeded trials and in 5 runs without a seed, as the extension runs; the new task's answers are clean; no other answer is flagged; and, on the 10 tasks the baseline measured, the run takes no more steps in all and a median no more than 10 % slower. Five clean runs rule out a frequent overclaim, not a rare one. The maintainer approved it ("yes, go ahead with both"), and the deletion of the merged branches.
- 2026-12-25: the maintainer merged Dependabot's #33 to #37. With #35 (`langchain-core` 1.9.6, `langgraph` 1.3.5), the agent sends Ollama byte-identical requests in all 10 tasks, checked with a fake Ollama, so the answer-check baseline stands. #37 brings the `pyflakes` type stubs up to the installed `pyflakes` 4.1. #34 (`@vscode/test-electron` 4.0.0) declares Node 24.5 or later, while the project pins Node 22: npm warns on every install, but its code uses no feature newer than Node 22, it is a development dependency that the `.vsix` does not ship, and the jobs that run it in a real VS Code pass. Moving development and CI to Node 24 is a follow-up, due before Node 22's support ends in April 2027. It needs the extension's tests checked on Node 24, since Node 23 broke jsdom.
- 2026-12-20: the project stays local for now. Nothing is published to the VS Code Marketplace, Open VSX or PyPI until the maintainer decides it is refined enough ("let's keep it local. once it's more refined we'll publish it"). GitHub Releases stay the way to install it.
- 2026-12-20: v0.2.0 is released ([release](https://github.com/RajaJamaal/Local-Code-Assistant-Agent/releases/tag/v0.2.0)). The order after it is the answer-check baseline, then the overclaim decision, then Phase 12, then Phase 11, with Phase 13 folded into them. The maintainer approved it ("yes, go ahead with both").
- 2026-12-20: before tagging, `chore/release-prep` adds a dry run to the release workflow, dates 0.2.0 for the tag's day, and the merged branches are deleted. The maintainer approved the tag and the deletions ("yes, go ahead with both").
- 2026-12-19: after #27 merged, the demo's answer copied the file and got it wrong there. The release waits for `fix/answer-without-file-copy` (ADR-0019). What is left in answers (overclaiming "applied", a miscounted file list) is recorded, not fixed, before the release: the change card shows the real state, and an answer check in the evaluation comes after the release.
- 2026-12-18: after #26 merged, the release's demo recording showed a muddled answer: the model repeated a proposed change and said it had made a mistake. The release waits for `fix/review-reply-wording` (ADR-0018). The evaluation checks files, not answers, so it had not caught this.
- 2026-12-18: the release waits for `fix/review-mode-accuracy`. Recording the release's demo with the real model showed the agent proposing a stray file, and the evaluation had only ever measured direct writes, which the extension never uses. Measured in review mode, a rename failed 3 of 30 trials. The fix gets one measured attempt: if it does not close the gap, the pull request ships the honest numbers and the gap as a follow-up. The maintainer delegated the decision ("go on as per best logical way forward").
- 2026-12-17: after the UX audit, the order is `fix/history-per-workspace`, then Phase 10, then the release (Phase 9). The history leak is fixed first in a small pull request of its own, so Phase 10 stays at its scope. The setup check (UX-12) joins Phase 9 only if its clean-environment quick start shows a new user a raw error. Phases 11 to 13 are decided after the release. The history saved before this fix cannot be split by workspace, so it is no longer shown but is not deleted. The maintainer approved the order.
- 2026-12-16: Phase 7 ships its accuracy (30 of 30 trials, no unasked change) with a median of 76 s per task, and its 60 s target moves to the follow-up `perf/agent-latency` instead of being lowered. The gate's decision is not folded into the agent's first reply: that would save about 13 s, but the decision would then see the editor's context, where an attached file could carry instructions. The maintainer delegated this decision ("proceed as per best practice").
- 2026-12-11: the committed virtualenv stays in history; Phase 0 only stopped tracking it. Rewriting history would not shrink the repository on GitHub, which keeps `refs/pull/*` pointing at the old commits.
- 2026-12-14: one local model, `qwen3:4b` (ADR-0012). The maintainer ruled out further model downloads, because the laptop is slow and both long waits and wrong answers are unacceptable. phi4-mini is removed after Phase 6 merges, with the maintainer's approval. Accuracy (Phase 7) and a UX audit (Phase 8) come before the release (Phase 9).
- 2026-12-12: the merged phase branches (`chore/repo-hygiene`, `test/ci-foundation`, `fix/security-hardening`, `feat/agent-core`, `feat/agent-server`, `feat/extension-ux`, `fix/review-wording`) are deleted. The integration test jobs "Extension in VS Code 1.85.0" and "Extension in VS Code stable" are required checks on `main`, beside the three from Phase 1.
- 2026-12-12: Phase 6 compares phi4-mini with one other model, `qwen3:4b`, instead of two or three. The maintainer approved only that download.
- 2026-12-11: the stale branches (`additinal_functionalities`, `model_replacement_to_ph4mini`, `sidebar_implementations`, `extension_ui_state_fixes`, `UI_enhancements`) are deleted, and PR #6 is closed. `main` is protected: a pull request merges only when the three CI checks pass.

## Status

| Phase | Branch | Pull request | Status |
| --- | --- | --- | --- |
| 0 | `chore/repo-hygiene` | [#7](https://github.com/RajaJamaal/Local-Code-Assistant-Agent/pull/7) | Merged |
| 1 | `test/ci-foundation` | [#8](https://github.com/RajaJamaal/Local-Code-Assistant-Agent/pull/8) | Merged |
| 2 | `fix/security-hardening` | [#10](https://github.com/RajaJamaal/Local-Code-Assistant-Agent/pull/10) | Merged |
| 3 | `feat/agent-core` | [#13](https://github.com/RajaJamaal/Local-Code-Assistant-Agent/pull/13) | Merged |
| 4 | `feat/agent-server` | [#15](https://github.com/RajaJamaal/Local-Code-Assistant-Agent/pull/15) | Merged |
| 5 | `feat/extension-ux` | [#16](https://github.com/RajaJamaal/Local-Code-Assistant-Agent/pull/16), fix [#17](https://github.com/RajaJamaal/Local-Code-Assistant-Agent/pull/17) | Merged |
| 6 | `feat/evals` | [#18](https://github.com/RajaJamaal/Local-Code-Assistant-Agent/pull/18) | Merged |
| 7 | `fix/agent-accuracy` | [#19](https://github.com/RajaJamaal/Local-Code-Assistant-Agent/pull/19), follow-up [#20](https://github.com/RajaJamaal/Local-Code-Assistant-Agent/pull/20) | Merged |
| 8 | `docs/ux-audit` | [#21](https://github.com/RajaJamaal/Local-Code-Assistant-Agent/pull/21) | Merged |
| 8 follow-up | `fix/history-per-workspace` | [#22](https://github.com/RajaJamaal/Local-Code-Assistant-Agent/pull/22) | Merged |
| 10 | `feat/ux-run-timeline` | [#23](https://github.com/RajaJamaal/Local-Code-Assistant-Agent/pull/23) | Merged |
| 9 prerequisite | `fix/review-mode-accuracy` | [#26](https://github.com/RajaJamaal/Local-Code-Assistant-Agent/pull/26) | Merged |
| 9 prerequisite | `fix/review-reply-wording` | [#27](https://github.com/RajaJamaal/Local-Code-Assistant-Agent/pull/27) | Merged |
| 9 prerequisite | `fix/answer-without-file-copy` | [#28](https://github.com/RajaJamaal/Local-Code-Assistant-Agent/pull/28) | Merged |
| 9 | `docs/release-v0.2.0` | [#29](https://github.com/RajaJamaal/Local-Code-Assistant-Agent/pull/29) | Merged |
| 9 release | `chore/release-prep` | [#30](https://github.com/RajaJamaal/Local-Code-Assistant-Agent/pull/30) | Merged; [v0.2.0](https://github.com/RajaJamaal/Local-Code-Assistant-Agent/releases/tag/v0.2.0) released 2026-12-20 |
| After 0.2.0 | `docs/post-release` | [#31](https://github.com/RajaJamaal/Local-Code-Assistant-Agent/pull/31) | Merged |
| After 0.2.0 | `feat/evals-answer-checks` | [#32](https://github.com/RajaJamaal/Local-Code-Assistant-Agent/pull/32) | Merged |
| After 0.2.0 | `fix/review-answer-overclaim` | [#38](https://github.com/RajaJamaal/Local-Code-Assistant-Agent/pull/38) | Merged |
| After 0.2.0 | `fix/nul-in-file-content` | [#39](https://github.com/RajaJamaal/Local-Code-Assistant-Agent/pull/39) | Merged |
| 12a | `feat/ux-change-review` | [#40](https://github.com/RajaJamaal/Local-Code-Assistant-Agent/pull/40) | Merged |
| 12b | `feat/ux-ask-edit-modes` | [#41](https://github.com/RajaJamaal/Local-Code-Assistant-Agent/pull/41) | Merged |
| 12b follow-up | `test/integration-reset` | [#42](https://github.com/RajaJamaal/Local-Code-Assistant-Agent/pull/42) | Merged |
| 12b follow-up | `fix/apply-unsaved` | [#43](https://github.com/RajaJamaal/Local-Code-Assistant-Agent/pull/43) | Merged |
| 12c | `feat/ux-command-transcript` | [#44](https://github.com/RajaJamaal/Local-Code-Assistant-Agent/pull/44) | Merged |
| 11a | `feat/ux-composer-layout` | [#45](https://github.com/RajaJamaal/Local-Code-Assistant-Agent/pull/45) | Merged |
| 11b | `feat/ux-composer-input` | [#46](https://github.com/RajaJamaal/Local-Code-Assistant-Agent/pull/46) | In review |
