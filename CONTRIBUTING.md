# Contributing

Thank you for helping. This guide covers setting up, the checks a change must pass, and how a change becomes a pull request. [docs/architecture.md](docs/architecture.md) explains how the code fits together, and [docs/ROADMAP.md](docs/ROADMAP.md) what is planned.

## Set up

You need [uv](https://docs.astral.sh/uv/), Node 22 (`.nvmrc` pins it) and, to try the agent for real, [Ollama](https://ollama.com) with `qwen3:4b`.

```bash
make setup                   # uv sync, and npm ci in vscode-extension/
uv run lca doctor            # is Ollama running, is the model installed?
```

Python dependencies are declared in `pyproject.toml` and pinned in `uv.lock` ([ADR-0001](docs/adr/0001-uv-pyproject-lockfile.md)). Add one with `uv add`, and run everything with `uv run`. Do not add a `requirements.txt` or `pip install` into the environment.

Try the agent in a temporary folder, not in the repository:

```bash
cd "$(mktemp -d)"
uv run --project path/to/Local-Code-Assistant lca run "Create a file hello.py that prints 'Hello, world!'"
```

Without Ollama, `LCA_MOCK_MODEL=1` replaces the model with one that echoes the task. Add `LCA_MOCK_SCRIPT=<file.json>` to make the mock play a list of replies, such as proposed changes.

## Checks

```bash
make check             # ruff, ESLint, mypy, tsc and the tests: what CI runs
make format            # apply ruff's fixes and formatting
make test-integration  # the extension inside a real VS Code
```

The other `make` targets:

```bash
make audit             # known vulnerabilities in the locked dependencies
make build-extension   # build the VS Code extension
make package-extension # build and package it into a .vsix
make evals             # measure the agent with the real model (about 35 minutes)
make evals-quick       # one repeat of every task, in a temporary folder (about 13 minutes)
make evals-report      # rebuild the evaluation report from its results, without a model
```

`make check` must pass before every push. To run the checks before every commit, install the hooks once with `uv run pre-commit install`.

**Tests never need a model.** The agent's model is a fake that replays scripted replies ([tests/README.md](tests/README.md)), and CI has no Ollama. Every test runs in a temporary folder, and nothing writes into the repository.

**Every behaviour change ships with tests.** A known bug gets a strict `xfail` test marked with its audit finding, `@pytest.mark.finding("SEC-2")`, and the fix removes the marker in the same commit.

**Changes to what the model reads are measured.** A change to the system prompt, to a tool's reply or to the model is judged by `make evals`, not by a run by hand. Delete `docs/evals/results.jsonl` first, run on an idle machine that stays awake, and commit the new report. It takes about 60 minutes on a laptop CPU. `make evals-quick` (about 13 minutes, in a temporary folder) is a first check. ADRs [0017](docs/adr/0017-measure-review-mode.md) to [0019](docs/adr/0019-say-the-user-sees-a-diff.md) show why the full run counts: a reply change that fixed one task broke another.

## Working on the extension

```bash
cd vscode-extension
npm run lint
npm run compile        # type-check and build dist/
npm test               # unit tests, with jsdom for the sidebar
npm run package:vsix   # build a .vsix
```

Open the repository root in VS Code and press `F5`. An Extension Development Host opens `examples/sample-workspace`, using this repository's `.venv`. Edit `src/`, never `dist/`.

### Where things are

- `src/extension.ts` registers the sidebar (`localCodeAssistant.history`). It keeps the form state, the history per workspace and the settings for every window (`src/lib/state.ts`, [ADR-0015](docs/adr/0015-history-per-workspace.md)). It runs each request as a timeline (`src/lib/timeline.ts`, [ADR-0016](docs/adr/0016-show-a-run-as-a-timeline.md)), keeps every outcome in the history (`src/lib/outcome.ts`) and asks before a command runs.
- `src/review.ts` shows proposed changes in the diff editor, applies them through `WorkspaceEdit`, rejects them and checks for conflicts.
- `src/workspaceFiles.ts` keeps the `@` file index, updated by a file watcher.
- `src/ollamaStatus.ts` is the status bar item.
- `src/lib/` holds the logic without VS Code, covered by `npm test`:
  - the agent client (`agentClient.ts`: one process, request ids, cancel, restart with backoff)
  - the protocol's types (`protocol.ts`, checked against `protocol/examples.json`)
  - the context sent (`context.ts`), step lines (`events.ts`) and command quoting for the approval dialog (`quote.ts`)
  - message validation, path confinement and proposed changes (`changes.ts`)
  - fuzzy matching (`fuzzy.ts`, `pathIndex.ts`), Ollama's status (`ollama.ts`), Markdown (`markdown.ts`) and the sidebar's HTML.
- `integration/` holds the tests that run inside VS Code with `@vscode/test-electron`.
- `media/webview.js` and `media/webview.css` are the sidebar's script and styles. `media/icon.svg` is its icon.

### How the sidebar works

- Form state is kept with `vscode.setState` while the sidebar is hidden, and restored from the extension when it opens.
- The extension sends rendered entries (`addEntry`, `replaceEntry`, `setEntries`) and status lines. The webview never re-renders the whole page.
- Typing `@` in the prompt posts `searchFiles`. The extension answers with `fileMatches`, and only the latest answer is shown. The chosen path becomes a chip in the page's own state; the selection's chip is the extension's, which keeps the copy of its text (ADR-0028).
- While a request runs, a live section shows the prompt, a clock, the current action, a row per action and the streamed answer, with a Stop button. Run is disabled until the request ends. The extension posts each row (`live` messages), and the webview builds every node with `textContent`.
- Every request becomes a history entry. A failed or stopped one ends with a card whose buttons post `outcomeAction`.
- Screen readers hear milestones from one hidden `role="status"` element. Nothing else is a live region.

### Debugging

- The **Local Code Assistant** output channel shows the agent's log, each step, approvals, applied changes, and when the agent process exits or restarts.
- **Help → Toggle Developer Tools** shows the webview's console.

## From change to pull request

1. **Branch** from an up-to-date `main`, named `type/short-scope`, such as `fix/review-wording`.
2. **Commit** in small [Conventional Commits](https://www.conventionalcommits.org/), such as `feat(agent): …`, `fix(extension): …` or `docs: …`. Each commit does one thing and builds on its own.
3. **Document:**
   - a CHANGELOG entry under `Unreleased`
   - docstrings or TSDoc on public code
   - an ADR in `docs/adr/` for each significant decision, copied from `template.md` and listed in [docs/adr/README.md](docs/adr/README.md)
   - the README and docs, where they change.
4. **Open the pull request** with the template: Why, What changed, How verified and Follow-ups. The maintainer reviews and merges every pull request.

Generated files are never committed: `.venv/`, `node_modules/`, `dist/`, `*.vsix`, bytecode, logs and test outputs.

## Releases

A maintainer dates the `Unreleased` section of the CHANGELOG, sets the version in `pyproject.toml` and `vscode-extension/package.json`, and pushes a `v*` tag on `main`. The release workflow checks the versions, builds the wheel, the sdist and the `.vsix`, and publishes a GitHub Release with that section as its notes. To check a release before tagging, run the workflow by hand (`gh workflow run release.yml --ref <branch>`): the dry run keeps the files and the notes as the run's artifact.
