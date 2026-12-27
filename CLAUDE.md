# Working agreement for AI-assisted sessions

This file is for Claude Code and other coding agents working in this repository. Humans are welcome to read it too. The plan lives in [docs/ROADMAP.md](docs/ROADMAP.md), and the findings it answers are in [docs/audit/2026-12-10-audit.md](docs/audit/2026-12-10-audit.md). Finding IDs such as CORE-1 refer to the audit.

## How work is delivered

- One branch per roadmap phase, named `type/short-scope` (for example `fix/security-hardening`).
- Branch each phase from an up-to-date `main`, and only after the previous phase's pull request has merged. Do not stack branches.
- Small [Conventional Commits](https://www.conventionalcommits.org/), such as `feat(agent): …`, `fix(extension): …` or `docs: …`. Each commit does one thing and builds on its own.
- Before every push, `make check` passes locally: lint, type checks and tests. Every behaviour change ships with tests.
- A known bug gets a strict `xfail` test marked with its audit finding (`@pytest.mark.finding("SEC-2")`). A fix removes the marker in the same commit. `uv run pytest --runxfail -m finding` shows that each remaining one still fails on its assertion.
- Every pull request has:
  - a description with Why, What changed, How verified and Follow-ups (see `.github/pull_request_template.md`)
  - a CHANGELOG entry under `Unreleased`
  - docstrings or TSDoc on public code
  - an ADR in `docs/adr/` for each significant decision
  - updated README and docs
  - the phase's row in the roadmap's Status table updated
- After opening a pull request, stop and wait for the maintainer's review.

## What needs the maintainer's explicit approval

- Merging any pull request. The maintainer reviews and merges every one.
- Force-pushes and any history rewrite.
- Deleting branches, locally or on GitHub.
- Releases and tags.
- Downloading new models.

Pushing a feature branch and opening its pull request do not need approval.

## Repository conventions

- Python dependencies are declared in `pyproject.toml` and pinned in `uv.lock` (ADR-0001). Use `uv sync` and `uv run`. Do not add `requirements.txt` or `pip install` into the environment.
- Generated files are never committed: `.venv/`, `node_modules/`, `dist/`, `*.vsix`, bytecode, logs and test outputs. `.gitignore` covers them.
- Tests and scripts must not write into the repository root. Use a temporary directory.
- Do not edit `vscode-extension/dist/`. Edit `vscode-extension/src/` and run `npm run compile`.
- Checking out a commit from before Phase 0 (including the old branches) tracks `.venv/`, `node_modules/` and `dist/`. Leaving it again deletes them from disk. Run `make setup` and `npm run compile` afterwards.

## Local environment

- Ollama runs as a system service on `127.0.0.1:11434` with `qwen3:4b`, the one model the project uses (ADR-0012). Never start a second Ollama server, and do not download other models.
- The target machine is a laptop CPU at about 12 to 14 prompt tokens per second, so a large prompt takes minutes. Keep prompts small, and use `LCA_MOCK_MODEL=1` or a fake model when the model's answer does not matter.
- The agent is the `lca` package in `src/lca/`, installed into `.venv` by `uv sync`. Try it with `uv run lca run "…"` in a temporary folder, never in the repository root.
- With phi4-mini, Ollama's native tool calls fail. JSON output constrained by an `anyOf` schema, one branch per tool, works (audit CORE-2).
- CI has no Ollama, so tests must not need a real model.
- `LCA_MOCK_SCRIPT=<file.json>`, with `LCA_MOCK_MODEL=1`, makes the mock model play a list of replies, for example to propose file changes.
- `make evals` measures the shipped setup with the real model (48 trials, about 60 minutes: 36 in Edit mode, 12 in Ask mode) and resumes from `docs/evals/results.jsonl`; delete that file to measure new code. `make evals-quick` runs one repeat in a temporary folder (about 13 minutes). Their timings count, so run nothing heavy alongside them, and keep the laptop awake: the targets block idle sleep through `systemd-inhibit`, but not a closed lid. A prompt or model change is judged against the report, not against a run by hand. `make evals-report` rebuilds the report without a model.
- `make test-integration` runs the extension inside a real VS Code. Without `xvfb-run`, it opens a test window on the desktop with a temporary profile and workspace. CI runs it on VS Code 1.85.0 and stable.
