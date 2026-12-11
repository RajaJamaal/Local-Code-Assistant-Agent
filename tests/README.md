# Tests

```bash
make test        # pytest with coverage, then the extension's tests
uv run pytest    # Python only, without coverage
cd vscode-extension && npm test   # extension only
```

No test needs Ollama. The agent's model is replaced by `FakeChatModel` (`tests/fakes.py`), which replays scripted replies and records everything the agent sends it. Every test runs in a temporary `workspace` folder (`tests/conftest.py`), so nothing is written into the repository.

## Known bugs as strict xfail tests

A known bug from the [audit](../docs/audit/2026-12-10-audit.md) is captured as a test marked `xfail` with the finding's ID. The suite runs with `xfail_strict`, so when a fix makes one of these tests pass, the run fails until its `xfail` marker is removed. That is how a fix proves it fixed the right thing.

To check that each of them still fails for the reason it names:

```bash
uv run pytest --runxfail -m finding
```

## Audit findings and their tests

| Finding | Test | State |
| --- | --- | --- |
| CORE-1 | `test_agent.py::test_the_model_is_told_about_its_tools` | xfail until Phase 3 |
| SEC-1 | `test_commands.py`: `test_programs_off_the_allowlist_are_refused`, `test_paths_are_refused_as_programs`, `test_a_command_cannot_write_outside_the_workspace` | passes (Phase 2) |
| SEC-2 | `test_file_tools.py`: `test_sibling_folder_sharing_the_prefix_is_outside`, `test_symlink_out_of_the_workspace_is_refused`, `test_symlinked_file_out_of_the_workspace_cannot_be_read`, `test_dangling_symlink_out_of_the_workspace_is_refused` | passes (Phase 2) |
| SEC-3 | `vscode-extension/test/webview.test.ts` (the sidebar script renders a malicious file name as text), `html.test.ts` (CSP and escaping) | passes (Phase 2) |
| SEC-4 | `vscode-extension/test/paths.test.ts` | passes (Phase 2) |
| SEC-6 | `vscode-extension/test/messages.test.ts`, `manifest.test.ts` | passes (Phase 2) |
| PERF-3 | `test_cli.py::test_context_is_read_from_stdin`, `vscode-extension/test/cliArgs.test.ts` | passes (Phase 2) |
| BUG-1 | `test_keyword_backends.py::test_simple_runner_name_containing_ls`, `test_simple_runner_ignores_keywords_in_the_context` | xfail until Phase 3 |
| BUG-2 | `test_agent.py::test_manager_imports_and_reuses_its_agent` | passes (fixed in Phase 0) |
| BUG-3 | `test_cli.py::test_model_failure_is_reported_as_failure` | xfail until Phase 3 |
| BUG-4 | `test_keyword_backends.py::test_keyword_agent_keeps_case`, `test_keyword_agent_name_before_the_word_file`, `test_keyword_agent_script_without_the_word_file` | xfail until Phase 3 |
| BUG-6 | `test_agent.py::test_manager_does_not_write_a_log_file_into_the_workspace`; the type errors are checked by mypy | xfail until Phase 3; mypy passes |
| HYG-2 | This suite replaces `tests/manual` | done |
| HYG-4 | `make check`: ruff, mypy, ESLint, tsc | done |

Not covered by a test yet, and why:

- **In the extension's VS Code glue: CORE-3, PERF-2, BUG-5, BUG-7.** They need VS Code itself; Phase 5 adds `@vscode/test-electron`. The extension's pure logic lives in `vscode-extension/src/lib/`, which `npm test` covers with `node:test` and jsdom.
- **About the model or the machine: CORE-2, PERF-1, PERF-4.** A fake model cannot show them. Phase 6's evaluation harness measures them against a real model.
- **About the repository, not the code: HYG-1, HYG-3, HYG-5, HYG-6, SEC-5, DOC-1, DOC-2, DOC-3.** CI's audit jobs cover SEC-5.
