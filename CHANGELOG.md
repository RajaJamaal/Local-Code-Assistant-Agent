# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- `pyproject.toml` and `uv.lock`, which pin every dependency ([ADR-0001](docs/adr/0001-uv-pyproject-lockfile.md)).
- The 2026-12-10 audit, the roadmap, this changelog, `CLAUDE.md`, ADRs in `docs/adr/` and a pull request template.
- `package:vsix` and `package:install` npm scripts for the extension.

### Changed

- The Makefile and CI install with `uv sync --locked` and run the tests with `uv run`.
- The README states what works today and what does not.

### Removed

- `requirements.txt`, along with the unused `requests`, `python-dotenv` and `langchain-community` dependencies.
- `scripts/maintenance/`, `scripts/diagnostics/`, 14 `tests/manual` scripts that could not fail, `src/agent/simple_agent.py`, and the empty `src/api` and `src/tests` packages.
- Commented-out legacy code in the extension.
- The virtualenv, `node_modules`, build outputs, bytecode, logs and stray test files from version control.

### Fixed

- The LangGraph backend no longer crashes on a fresh install: `psutil` is now declared.
- The extension's `repository` URL in `package.json`, and source maps left out of the packaged `.vsix`.
