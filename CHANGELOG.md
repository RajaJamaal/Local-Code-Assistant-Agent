# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- A pytest suite that needs no Ollama: a temporary-workspace fixture, a fake chat model, the three old CI scripts ported, and strict `xfail` tests for 12 known bugs. Branch coverage is reported, with a 65% floor.
- `make check` (ruff, ESLint, mypy, tsc, pytest), `make audit` (pip-audit, npm audit) and a pre-commit configuration.
- ESLint for the extension.
- F5 launch and build tasks, opening a sample workspace in the Extension Development Host.
- CI jobs for linting, type checks, tests with a coverage summary, the extension build and dependency audits; Dependabot for uv, npm and GitHub Actions.

- `pyproject.toml` and `uv.lock`, which pin every dependency ([ADR-0001](docs/adr/0001-uv-pyproject-lockfile.md)).
- The 2026-12-10 audit, the roadmap, this changelog, `CLAUDE.md`, ADRs in `docs/adr/` and a pull request template.
- `package:vsix` and `package:install` npm scripts for the extension.

### Changed

- CI builds the extension on Node 22 LTS instead of end-of-life Node 18.
- Python code is formatted with ruff, and its lint and type errors are fixed without changes in behaviour.
- The Makefile and CI install with `uv sync --locked` and run the tests with `uv run`.
- The README states what works today and what does not.

### Removed

- `tests/manual/`, replaced by the pytest suite, and the `test-cli`, `test-json`, `test-llm` and `test-all` make targets.
- `requirements.txt`, along with the unused `requests`, `python-dotenv` and `langchain-community` dependencies.
- `scripts/maintenance/`, `scripts/diagnostics/`, 14 `tests/manual` scripts that could not fail, `src/agent/simple_agent.py`, and the empty `src/api` and `src/tests` packages.
- Commented-out legacy code in the extension.
- The virtualenv, `node_modules`, build outputs, bytecode, logs and stray test files from version control.

### Fixed

- The LangGraph backend no longer crashes on a fresh install: `psutil` is now declared.
- The extension's `repository` URL in `package.json`, and source maps left out of the packaged `.vsix`.
