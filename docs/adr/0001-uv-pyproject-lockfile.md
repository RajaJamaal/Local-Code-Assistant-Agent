# ADR-0001: Manage Python dependencies with uv, pyproject.toml and a lockfile

- Status: Accepted
- Date: 2026-12-10
- Phase: 0 (`chore/repo-hygiene`)
- Findings: BUG-2, SEC-5, HYG-1

## Context

The project declared its dependencies in `requirements.txt` with lower bounds only, so two installs a month apart could get different versions. The list did not match the code:

- `psutil`, which `src/agent/manager.py` imports, was missing, so the LangGraph backend crashed on a fresh install (BUG-2).
- `requests`, `python-dotenv` and `langchain-community` were declared but never imported.
- The installed environment had 162 known advisories, and nothing recorded which versions had been tested (SEC-5).

The virtualenv itself was committed to git instead (HYG-1).

## Decision

- Declare the direct dependencies in `pyproject.toml`, with only what the code imports.
- Pin the full resolved set, with hashes, in `uv.lock`, which is committed.
- Install with `uv sync --locked` locally, in the Makefile and in CI, and run commands with `uv run`.
- Mark the project `package = false` for now: the scripts import `src` from the repository root. Phase 4 makes it the installable `lca` package.

## Alternatives considered

- **Pin exact versions in `requirements.txt`** with `pip freeze`. Pins transitive packages without telling them apart from direct ones, has no hashes unless pip-tools is added, and needs a separate dev-requirements file later.
- **pip-tools** (`requirements.in` compiled to `requirements.txt`). Works, but uv does the same, also manages the Python version and the virtualenv, and is much faster in CI.
- **Poetry.** A heavier tool with its own metadata format. uv uses standard `[project]` metadata, so it is easy to leave later.

## Consequences

- Every install, local or CI, gets the same versions, and CI fails if `uv.lock` is out of date with `pyproject.toml`.
- Contributors need uv installed. The README's setup now starts with it.
- Upgrades become deliberate: `uv lock --upgrade` and a pull request. Dependabot (Phase 1) can open them.
- `pip-audit` in Phase 1 can check the lockfile instead of whatever happens to be installed.
