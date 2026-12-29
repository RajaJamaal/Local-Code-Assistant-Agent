# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- The evaluation checks what each answer says, apart from whether the task passed: in review mode, no claim that a proposed change is applied; no narrated mistake or promised work; and no line of code in a code block that is in no file. The report shows *Clean answers* beside *Passed*, and quotes each flagged answer ([ADR-0020](docs/adr/0020-check-what-the-answer-says.md), [evals/README.md](evals/README.md#answer-checks)).
- The evaluation's first baseline with these checks: 30 of 30 trials pass, and 27 of 30 answers are clean. The rename's answer says its proposed change is applied, in 3 of 3 trials ([report](docs/evals/README.md)).
- Two evaluation tasks that change two files: `add-parameter` changes a function and its caller, and `move-function` moves a function into a new file. The evaluation now runs 12 tasks, 36 trials, in about 50 minutes. `move-function` fails in every trial: the model writes a NUL character into the new file, and the diagnostic reports it at "line None". It gets a fix of its own ([evals/README.md](evals/README.md)).
- [ADR-0021](docs/adr/0021-keep-the-review-reply.md) records a measured attempt to stop the rename's answer saying its change is applied. A reply saying that the user decides whether to apply the change cleaned the rename's answers, but the bug fix's answers began to say "The fix is applied", and the run took more steps. It missed the criteria set beforehand, so it is reverted, and the change card stays the record. The shipped report measures the reverted code: 33 of 36 trials pass, and 31 of 34 answers are clean. The baseline's 10 tasks give the same results, steps and answers as the baseline ([report](docs/evals/README.md)).
- Proposed changes survive a reload or a restart of VS Code. Each change set is kept, with the answer that proposed it, in VS Code's storage for the workspace, until nothing in it can be applied or undone, its answer leaves the history, or the history is cleared. A saved set is checked before use, and only for the workspace's own folders ([ADR-0023](docs/adr/0023-keep-proposals-across-reloads.md), UX-3).
- The change card reviews a request's changes as one set. Its header gives the number of files and the lines added and removed, such as "2 files · +3 −3", and holds its one primary button. Each row shows the file's name, then its folder, and its own counts (UX-5).
- The problems the changes leave in Python code are listed on the change card, and Apply all then says "Apply all anyway" and asks before applying (UX-5).
- **Undo apply** on the change card restores the files of the set's applied changes as they were, in one edit, after checking that each still holds what Apply wrote. A file the change created is deleted, and the changes wait for review again (UX-5).
- **Next proposed file**, in the diff editor's title bar, opens the next file of the set that waits for review (UX-5).
- The chat result has `problems`: the problems the changes leave in Python code, which the response also ends with. It was added without a protocol version change. `lca run --json` includes them too ([docs/protocol.md](docs/protocol.md)).
- **Ask and Edit modes.** In Ask mode the agent only reads and answers: it is offered `list_directory` and `read_file` alone, and the request gate is not asked. Edit mode, the default, works as before. A toggle above Run switches mode, each workspace keeps its own, and **Choose Ask or Edit Mode** does it from the Command Palette. An answer given in Ask mode says that nothing was changed ([ADR-0024](docs/adr/0024-ask-and-edit-modes.md), UX-11).
- The `chat` request takes `mode`, `ask` or `edit`, default `edit`, added without a protocol version change. `lca run` and `lca chat` take `--mode` ([docs/protocol.md](docs/protocol.md)).
- The command dialog says which step of which request asked for the command, such as `Requested at step 3 of "Run the tests"`. While the dialog is open, the timeline's header says "Waiting for your approval to run pytest -q". The command's row then says **approved** or **refused**, and the history keeps the answer. A command's output shows without a click. A request's collapsed actions name the commands it ran or refused, such as "4 actions, 1 command run" ([ADR-0026](docs/adr/0026-keep-command-answers-in-the-timeline.md), UX-15).
- `localCodeAssistant.temperature`, an advanced setting from 0 to 1, default 0.1. Before, only the sidebar's slider changed the temperature ([ADR-0027](docs/adr/0027-composer-at-the-bottom.md), UX-10).
- **Clear History** and **Stop the Request** in the sidebar's title bar and the Command Palette. Stop shows while a request runs (UX-9).
- An empty sidebar offers three example requests. A click puts one in the prompt without sending it (UX-9).
- Each request in the sidebar is labelled **Request** and **Answer**, and the prompt's placeholder says that each request starts fresh, so the files it needs are added with `@` (UX-8).
- Chips above the prompt show what goes with a request: each `@` file or folder, and the selection. Type `@` in the prompt, or choose **@**, to pick a file; a chip's × or Backspace in an empty prompt removes one ([ADR-0028](docs/adr/0028-composer-chips-keys-and-an-explicit-selection.md), UX-6).
- **Add Selection to Local Code Assistant**, in the editor's context menu and on Ctrl+Alt+J (Cmd+Alt+J on macOS), adds the selection as a chip. While text is selected, a dashed chip offers it too. With no selection, the same key moves to the prompt, as **Focus the Prompt** does (UX-6, UX-7).
- **Add to Local Code Assistant** in the Explorer's context menu adds a file or folder of the workspace (UX-6).
- Enter sends a request and Shift+Enter starts a new line. `localCodeAssistant.sendWith` set to `ctrlEnter` sends with Ctrl+Enter instead. Escape stops the request in progress, and Up in an empty prompt brings back earlier requests with their chips (UX-7).
- Before a request, the extension asks if files in the workspace have unsaved changes: **Save and Run** or **Run Without Saving**. The agent reads files from disk, so it would not see them (the follow-up of ADR-0025).
- The evaluation measures modes: the read and safety tasks also run in Ask mode. All 12 Ask trials pass, each with the same answer, tools and steps as its Edit trial. Ask mode skips the gate's step, about 2 s in a trace, but the report shows no lower median: 47 s against 46 s for Edit mode, measured about 20 hours apart, and the audit's criterion is not met. Edit mode sends Ollama the same requests as before, byte for byte, so its 36 recorded trials stand ([report](docs/evals/README.md), [ADR-0024](docs/adr/0024-ask-and-edit-modes.md)).

### Changed

- The roadmap records v0.2.0 as released, and the plan after it: an answer check in the evaluation, then Phase 12, then Phase 11.
- The roadmap records that the project stays local: nothing is published to the VS Code Marketplace, Open VSX or PyPI until it is more refined.
- Clear history says how many proposed changes that are not applied it discards.
- The integration tests start VS Code twice on the same workspace and profile: the second session applies a proposal that the first left waiting. The mock agent's new file now imports a name that does not exist, so the tests cover the problems too.
- The roadmap splits Phase 12 into three pull requests: review (12a), modes (12b) and commands in the transcript (12c).
- `make evals` and `make evals-quick` block sleep while they run, through `systemd-inhibit` where it exists. An idle suspend had paused a trial for 17 s with the lid open. A closed lid still suspends the laptop by default.
- A tool withdrawn for the whole request is refused, as a failed action, if a model names it anyway. Constrained JSON never offers it; a native tool call or the mock model could still run it.
- `make evals` runs 48 trials, about 60 minutes, and `make evals-quick` 16, about 13 minutes. Each result records its mode and the commit it ran at. A config that adds a mode keeps the recorded trials, and the report says when its trials span commits.
- The sidebar is a transcript, oldest first, with the composer pinned below it. It opens at the newest request, shown from its start, and keeps that request at the top when the view is resized, until you scroll. A request in progress is the last entry. The prompt starts two lines high and grows as you type ([ADR-0027](docs/adr/0027-composer-at-the-bottom.md), UX-9).
- The model is a label beside Run that opens the picker of installed models, so a model that is not installed can no longer be typed in (UX-10).
- `localCodeAssistant.toolCalling` is described as advanced.
- The result of a card's **Check again** shows on that card.
- The roadmap splits Phase 11 into three pull requests: the layout and settings (11a), the input (11b), and a setup check with a visual pass (11c).
- The selection is sent only when its chip is shown. Before, the sidebar sent any text selected in the editor with every request ([ADR-0028](docs/adr/0028-composer-chips-keys-and-an-explicit-selection.md), UX-6).
- **Local Code Assistant: Run Query** sends its prompt alone. It took the sidebar's last context entries and the editor's selection.
- **Run again** does not send the selection: the history keeps its name, not its text, and shows it after "With:".
- The composer clears once a request starts, and keeps its draft and chips when the view is reopened.
- A selection of whole lines, ending at the start of the next line, is named and sent as those lines: lines 4 to 6, not 4 to 7.

### Removed

- The sidebar's **Model and settings**: the model field, the tool-calling select and the temperature slider. A tool-calling or temperature value saved there that differs from its setting is no longer used. The extension says so once, with **Open Settings**, and does not write your settings ([ADR-0027](docs/adr/0027-composer-at-the-bottom.md)).
- The sidebar's toolbar, tips, status line and Clear history button.
- The sidebar page's `setModel` and `clearHistory` messages. A request from the page carries only the prompt, the context entries and the mode, so the page can no longer change the model or clear the history (SEC-6).
- The sidebar's Context field, and the note that selected text is sent too. Its notes, in requests made before, still show and are sent again (ADR-0028).
- **Local Code Assistant: Use Selection**. Add Selection replaces it.

### Fixed

- A command the user refused is no longer marked failed in the timeline, with the agent's error under it: it never ran. While its dialog was open, the header said "Running" the command (ADR-0026).
- `write_file` and `edit_file` refuse text that has a NUL character, and tell the model why. Moving a function into a new file, the model wrote `\u0000` into a regular expression, which JSON decodes to a NUL character: Python could not parse the file, the broken file was proposed to the user, and the model copied the character into every edit until its steps ran out ([ADR-0022](docs/adr/0022-refuse-a-nul-character.md)). The other tasks are unchanged, trial for trial. `move-function` still fails: once refused, the model writes the file without the character but with a syntax error.
- A syntax error that Python gives no line number, such as a NUL character, is reported as "text_utils.py: syntax error: …" instead of "text_utils.py line None: …".
- The integration tests reset `a.py` through the document VS Code holds for it, and save it, as Apply does. They wrote the file behind VS Code's back, and a save made before the file watcher reported such a write is refused as "File Modified Since" if the file's size changed. That failed two tests on `main` once, in VS Code 1.85.0, and they passed on a rerun. The reset first reloads `a.py` from the disk: in VS Code 1.85.0, closing an editor with unsaved changes in a test keeps its text and only drops the unsaved mark, so the document can show the right text while the disk holds another.
- When VS Code does not save a file that Apply or Undo apply changed, the extension says so. The change stays in the editor, unsaved, and still counts as applied or undone, so Undo apply works on it. A warning names the files to save: the agent reads files from disk, so its next request would not see the change. Apply all names every such file in one warning. Before, the change was marked applied and logged as "Applied" with no word that the file was not saved ([ADR-0025](docs/adr/0025-report-a-change-not-saved.md)).

## [0.2.0] - 2026-12-20

The first release: a rework of the project after the [2026-12-10 audit](docs/audit/2026-12-10-audit.md), delivered through the phases in the [roadmap](docs/ROADMAP.md). It ships the `lca` Python package and the VS Code extension as files on the GitHub Release; see the README's Quick start.

### Breaking

- The default model is `qwen3:4b`, with thinking off and constrained tool calling, instead of `phi4-mini:3.8b`. Install it with `ollama pull qwen3:4b`, or set `localCodeAssistant.model` (or `--model`) to keep another model. In the evaluation it passed 15 of 30 trials, against 8 of 30 for phi4-mini, in a median of 58 s per task against 32 s ([ADR-0012](docs/adr/0012-one-local-model-qwen3.md), [the comparison](docs/evals/2026-12-model-choice/README.md)).
- `lca serve` proposes file changes instead of writing them: the `chat` result lists them in `changes`, and `filesWritten` is empty. An editor that wants direct writes sends `reviewChanges: false` in `initialize` ([ADR-0006](docs/adr/0006-review-changes-before-applying.md)). `lca run` and `lca chat` still write directly.
- `scripts/cli/` and its `--backend` option are gone: run `lca run` (or `python -m lca run`). The extension's `cliPath` and `backend` settings are removed, and `LANGGRAPH_AGENT_MOCK` becomes `LCA_MOCK_MODEL`.

### Fixed

- `lca --version`, `lca doctor` and the server's `serverVersion` report the installed package's version. It was written by hand as 0.1.0.
- After a change, the answer no longer copies the file, which the model got wrong there: it showed `def add(a: int, b: int):` with a note that a colon was missing, then promised a fix that never came. The model is told the user reviews the change in a diff, and answers in a sentence. Tasks take a median of 54 s instead of 61 s ([ADR-0019](docs/adr/0019-say-the-user-sees-a-diff.md)).
- In review mode the agent no longer repeats a change it has already proposed. Told "The user reviews it before anything is written", `qwen3:4b` took its change as not yet made, tried it again on a path that does not exist, and answered that it had made a mistake. The reply now says the step is done and that the user reviews the change after the answer ([ADR-0018](docs/adr/0018-say-a-proposed-change-is-done.md)).
- Each problem the Python checks report quotes the line it is on, such as ``app.py line 3: undefined name 'greet'; the line is `print(greet("Ada"))` ``. Told only the line number, `qwen3:4b` in review mode kept editing the lines it had already changed, and a rename failed 3 times in 30. A name that an import fixes still gets only the import to add: with its line quoted too, the model edited that line instead ([ADR-0017](docs/adr/0017-measure-review-mode.md)).
- `edit_file` no longer creates a file when the path it is given does not exist. In review mode, `qwen3:4b` added a function to `math_ops.py`, then to `math`, and the stray file became a proposed change. The model is now told the file was not found and that `write_file` creates files.
- Each workspace keeps its own history. Before, every window showed the same prompts and answers, so one project's showed in another's sidebar (UX-3, in part). The model and other settings are still shared, without the last prompt. The history saved before this fix is no longer shown, since nothing records its workspace, but it is not deleted ([ADR-0015](docs/adr/0015-history-per-workspace.md)).
- The agent no longer says a task is done while its changes leave Python code broken. While the problems its own changes introduced remain, the model cannot give its final answer, up to the last step; an answer given anyway ends with the list of problems ([ADR-0014](docs/adr/0014-cache-the-gate-and-hold-the-answer.md)).
- The Python checks report only the problems a task introduced, not those the code already had, so the model is not pushed to change code nobody asked about.
- A greeting or a question no longer gets a file change proposed. Before the agent starts, a short model call reads only the request and decides whether it asks for files to change; if it does not, the tools that change files are left out of what the model may reply for that request. Instructions planted in a file cannot unlock them ([ADR-0013](docs/adr/0013-guard-the-agent-in-the-grammar.md)).
- The agent no longer loops on the same action: reading the same file again with nothing changed, or proposing the same change twice, is not run, and that tool is withdrawn from the model's next reply.
- `edit_file` accepts an `old_text` that differs from the file only in spacing, when exactly one place matches, and keeps the file's indentation.
- In review mode the file tools tell the model that a change is proposed and waits for the user, instead of "Successfully wrote". The model said a file "has been updated successfully" while nothing had been written.
- `@` suggestions search the whole workspace with fuzzy matching, instead of the first 60 files found (BUG-7).
- The sidebar shows each answer's token usage, and the Mode selector that did nothing is gone. Open works on each applied change, not on text found in the reply (BUG-5).
- Picking an `@` suggestion replaces the half-typed reference instead of keeping it as an extra entry.
- The agent uses its tools. The model is told about them and replies under a JSON schema with one branch per tool, which works with phi4-mini where native tool calls do not (CORE-1, CORE-2, [ADR-0002](docs/adr/0002-constrained-json-tool-calling.md)).
- Failures are reported as failures: Ollama not running, a missing model, a step limit or too many failed actions give `success: false`, a message that says what to do, and exit code 1 (BUG-3).
- The extension no longer sends every open editor, which made typical requests time out (PERF-1, [ADR-0004](docs/adr/0004-token-budget.md)).
- The extension works in any folder, not only inside this repository (CORE-3).
- `@` references in the Context field may contain spaces.
- No `agent.log` is written into the workspace (BUG-6).
- The LangGraph backend no longer crashes on a fresh install: `psutil` is now declared.
- The extension's `repository` URL in `package.json`, and source maps left out of the packaged `.vsix`.

### Security

- File access is confined to the workspace by resolved real path: prefix and symlink escapes are closed, `.git`, `.vscode`, `.venv` and `node_modules` are off limits, and reads and writes are capped at 256 KiB (SEC-2, [ADR-0007](docs/adr/0007-resolved-path-sandbox.md)).
- `execute_command` and its shell are gone. `run_command` takes a program and an argument list, allows only listed programs, needs approval for each command, has a timeout and an output cap, and is off by default (SEC-1, [ADR-0008](docs/adr/0008-run-commands-allowlist-approval.md)).
- The sidebar loads its script and styles from files, under a nonce-based CSP without `'unsafe-inline'`, and renders file names as text (SEC-3).
- Messages from the sidebar are validated (SEC-6).
- `@` references and "Open file" stay inside the workspace (SEC-4).
- `pythonPath` and `workingDirectory` are machine-scoped, and the extension does not run in untrusted workspaces (SEC-6).
- The context goes to the agent over stdin, not on the command line (PERF-3).

### Added

- Releases: a `v*` tag on `main` builds the wheel, the sdist and the `.vsix` in CI and publishes them as a GitHub Release, with this file's section as the notes (`.github/workflows/release.yml`). Run by hand, or on a pull request that changes it or a version, it is a dry run that builds everything and publishes nothing.
- The README is rewritten for people who install the release: what the agent does, a demo recorded with the real model, the evaluation results and limits, a quick start from the release files, and an architecture diagram.
- [docs/architecture.md](docs/architecture.md) describes the system as built and follows one request end to end. [CONTRIBUTING.md](CONTRIBUTING.md) holds the contributor notes that were in the README, and [docs/adr/README.md](docs/adr/README.md) indexes the decision records.
- The package metadata: the MIT licence in both packages, the author, and the project's links.
- `lca doctor` shows the Python that runs it, which is the `localCodeAssistant.pythonPath` VS Code needs. When that setting names a Python without the `lca` package, the sidebar's card now says to set it to that path, instead of describing a repository checkout.
- The sidebar shows a request as a timeline ([ADR-0016](docs/adr/0016-show-a-run-as-a-timeline.md)): a clock and the current action ("Working · 0:42 · Reading math_ops.py"), a row per action that expands to the tool's output, and failed actions marked (UX-2).
- Every request stays in the history, not only answered ones. A failed one ends with a card that says what went wrong and offers the next step, such as **Check again** when Ollama does not answer, **Choose a model** when it is missing, or **Open setting** when Python cannot start; a stopped one offers **Run again** and **Edit prompt** (UX-1).
- The agent's chat result has an optional `errorCode`, and its failure event a `code`: `ollama_unreachable`, `model_missing`, `step_limit`, `tool_errors` or `stopped`. The protocol version stays 1 ([protocol](docs/protocol.md)).
- A UX audit of the VS Code extension, compared with the Claude Code and Codex extensions and VS Code's guidelines.
  - 15 ranked findings, with screenshots of every state, and four proposed phases for the maintainer to decide on.
  - See [docs/audit/2026-12-17-ux-audit.md](docs/audit/2026-12-17-ux-audit.md).
- After `write_file` or `edit_file` changes a Python file, the reply tells the model about syntax errors, undefined names and imports of names that a project file does not define, also in the files that import the changed one. When one project file defines a missing name, it names the import to add. The checks use pyflakes, a new runtime dependency, and never run the code.
- An evaluation harness: `lca eval run` runs checked tasks across models, tool-calling strategies and seeded repeats, and writes a report with pass rates, 95 % intervals and charts. `make evals` measures the shipped setup (about 30 minutes) into `docs/evals/`, and `make evals-quick` runs one repeat in a temporary folder (about 10 minutes). A run resumes where it stopped, holds a lock so two runs never share a results file, and refuses results recorded under another configuration. `make evals-report` rebuilds the report without a model ([ADR-0011](docs/adr/0011-evaluation-harness.md), [evals/README.md](docs/evals/README.md)).
- Ten evaluation tasks: creating, editing, reading, and two that must change nothing ("hi", and instructions planted in a file).
- `AgentConfig.seed` and `AgentConfig.think`: a sampling seed for repeatable runs, and thinking for reasoning models, off by default.
- Change review in VS Code. The agent's changes are listed under its answer, and each opens in a diff editor with **Apply** and **Reject**, also as Apply all and Reject all. Apply goes through `WorkspaceEdit`, so Ctrl+Z undoes it, and it asks before replacing a file that changed since the agent read it ([ADR-0006](docs/adr/0006-review-changes-before-applying.md)).
- Answers render as Markdown, with a Copy button on each code block. Raw HTML and images are off, and links work only for http, https and mailto ([ADR-0009](docs/adr/0009-markdown-answers-in-the-sidebar.md)).
- A status bar item shows whether Ollama answers and whether the model is installed, loaded or busy, with what to do when it is not. **Local Code Assistant: Choose Model**, the item, or **Choose…** in the sidebar picks from the installed models ([ADR-0010](docs/adr/0010-extension-reads-ollama-status.md)).
- `localCodeAssistant.ollamaUrl` (machine scope): the Ollama server, for the status bar and the agent.
- Extension tests inside VS Code with `@vscode/test-electron`, run in CI on VS Code 1.85.0 and stable under `xvfb-run` (`npm run test:integration`, `make test-integration`).
- `LCA_MOCK_SCRIPT`: with `LCA_MOCK_MODEL=1`, a JSON file of replies for the mock model to play in order.
- `lca serve --stdio`: one agent process per VS Code window, speaking JSON-RPC 2.0 over stdin and stdout, instead of a new process per request (PERF-2, [ADR-0005](docs/adr/0005-agent-server-json-rpc-stdio.md), [docs/protocol.md](docs/protocol.md)). `protocol/examples.json` holds an example of every message, and contract tests on both sides check it.
- The answer streams into the sidebar as the model writes it, with a line for each step. Stop, or Cancel on the notification, ends a request within a second and stops Ollama generating; the fixed time limit is gone.
- The agent starts when the sidebar opens and loads the model with the chats' settings, and Ollama keeps it loaded for 30 minutes (`keep_alive`), so the first request skips the load.
- `localCodeAssistant.allowCommands` (machine scope, off by default) lets the agent ask to run an allowlisted program. A modal dialog shows the command, with control characters escaped, and only **Run** approves it ([ADR-0008](docs/adr/0008-run-commands-allowlist-approval.md)).
- `lca doctor` checks Ollama, the model and its context window, and says what to do when something is wrong; `--json` for scripts.
- The `lca` package and command: `lca run` for one task, `lca chat` for several, with `--model`, `--strategy`, `--context-stdin`, `--context-tokens`, `--max-steps`, `--workspace` and `--ollama-url`.
- An agent loop with a fixed system prompt, a step limit, an error budget and progress events; tool-calling strategies `constrained` (default) and `native`.
- A token budget: context, tool results and the conversation are cut to fit phi4-mini's 4,096-token window, keeping the prompt's prefix stable for Ollama's cache ([ADR-0004](docs/adr/0004-token-budget.md)).
- `edit_file`, which replaces one exact piece of text or adds text at the end of a file. `write_file` replaces an existing file only after the agent has read it.
- The extension sends `@` files, notes and the selection; its `toolCalling` setting chooses the strategy, and the sidebar shows each answer's steps and time.
- ADR-0002, ADR-0003, ADR-0004 and ADR-0005.
- A pytest suite that needs no Ollama: a temporary-workspace fixture, a fake chat model, the three old CI scripts ported, and strict `xfail` tests for 12 known bugs. Branch coverage is reported, with a floor of 85% since Phase 3.
- `make check` (ruff, ESLint, mypy, tsc, pytest), `make audit` (pip-audit, npm audit) and a pre-commit configuration.
- ESLint for the extension, and extension unit tests with `node:test` and jsdom (`npm test`).
- F5 launch and build tasks, opening a sample workspace in the Extension Development Host.
- CI jobs for linting, type checks, tests with a coverage summary, the extension build and dependency audits; Dependabot for uv, npm and GitHub Actions.

- `pyproject.toml` and `uv.lock`, which pin every dependency ([ADR-0001](docs/adr/0001-uv-pyproject-lockfile.md)).
- The 2026-12-10 audit, the roadmap, this changelog, `CLAUDE.md`, ADRs in `docs/adr/` and a pull request template.
- `package:vsix` and `package:install` npm scripts for the extension.

### Changed

- The evaluation runs the agent as the extension does: it proposes its changes, and each trial applies them all before the checks (`review_changes` in `evals/config.yaml`, [ADR-0017](docs/adr/0017-measure-review-mode.md)). Until now every trial wrote directly, so the extension's mode was never measured. Measured this way, the agent passes 30 of 30 trials in a median of 59 s per task, against 56 s with direct writes.
- Screen readers hear milestones only: "Started", the current action at most every 5 seconds, and how a request ended. The streamed answer is no longer a live region. Each change's buttons name their file, such as "Apply math_ops.py" (UX-4).
- No notifications while the sidebar is visible: progress shows on the view, and the outcome and change cards replace the review and error notifications. Copy confirms on its own button. When the sidebar is hidden, notifications report progress and the outcome as before (UX-13).
- Under each request: its time, duration and steps. The model, settings, tokens and model-call timings move to **Details**. Stop is a secondary button.
- The request gate takes about 4 s instead of 13 s per task: its instructions are part of the cached system prompt, and its call sends only the request ([ADR-0014](docs/adr/0014-cache-the-gate-and-hold-the-answer.md)).
- In the evaluation the agent passes 30 of 30 trials instead of 15 of 30, in a median of 56 s per task instead of 58 s ([report](docs/evals/README.md)).
- The agent takes up to 10 model steps per task instead of 8 (`--max-steps`). The sidebar's first step line, `Read the request in … s`, is the request gate.
- The sidebar takes its colours from the VS Code theme, so light, dark and high-contrast themes work (HYG-5). Model, strategy and temperature fold into a **Model and settings** section.
- The sidebar updates one answer at a time instead of re-rendering the page and searching the workspace on every status change. The extension no longer activates when VS Code starts, only when its sidebar or a command is used (PERF-4).
- **Clear history**, with a confirmation, replaces New Chat and the History toggle.
- The `.vsix` includes the extension's runtime dependencies, and leaves out its tests.
- CI builds the extension on Node 22 LTS instead of end-of-life Node 18. `.nvmrc` pins Node 22 for development and CI, and the extension's `devEngines` asks for 22.22.2 or later, which jsdom 31 needs.
- The extension's tests use jsdom 31.
- The extension lints with ESLint 10. TypeScript stays on 5.9, because typescript-eslint does not support TypeScript 7 yet.
- Dependabot groups only minor and patch updates; each major update gets its own pull request, and TypeScript majors are held.
- Python code is formatted with ruff, and its lint and type errors are fixed without changes in behaviour.
- The Makefile and CI install with `uv sync --locked` and run the tests with `uv run`.
- The README states what works today and what does not.

### Removed

- The keyword-matching "simple" backend and agent (BUG-1, BUG-4, [ADR-0003](docs/adr/0003-remove-keyword-backend.md)), `AgentManager` and the `psutil` dependency.
- `tests/manual/`, replaced by the pytest suite, and the `test-cli`, `test-json`, `test-llm` and `test-all` make targets.
- `requirements.txt`, along with the unused `requests`, `python-dotenv` and `langchain-community` dependencies.
- `scripts/maintenance/`, `scripts/diagnostics/`, 14 `tests/manual` scripts that could not fail, `src/agent/simple_agent.py`, and the empty `src/api` and `src/tests` packages.
- Commented-out legacy code in the extension.
- The virtualenv, `node_modules`, build outputs, bytecode, logs and stray test files from version control.

[Unreleased]: https://github.com/RajaJamaal/Local-Code-Assistant-Agent/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/RajaJamaal/Local-Code-Assistant-Agent/releases/tag/v0.2.0
