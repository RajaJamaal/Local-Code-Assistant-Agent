# Tests

```bash
make test        # pytest with coverage, then the extension's tests
uv run pytest    # Python only, without coverage
cd vscode-extension && npm test   # extension only
make test-integration             # the extension inside a real VS Code
```

No test needs Ollama. The agent's model is replaced by `FakeChatModel` (`tests/fakes.py`), which replays scripted replies and records everything the agent sends it, including the JSON schema of each call. `action(...)` and `final(...)` build constrained replies. Every test runs in a temporary `workspace` folder (`tests/conftest.py`), so nothing is written into the repository. CLI tests run `python -m lca` in a subprocess with `LCA_MOCK_MODEL=1`.

The extension's integration tests (`vscode-extension/integration/`) run inside VS Code with `@vscode/test-electron`. They use the real agent server with `LCA_MOCK_MODEL=1` and `LCA_MOCK_SCRIPT`, which makes the mock propose changes, and a stub Ollama API for the status bar. CI runs them on VS Code 1.85.0 and stable under `xvfb-run`. See [docs/vscode.md](../docs/vscode.md#tests).

## Known bugs as strict xfail tests

A known bug from the [audit](../docs/audit/2026-12-10-audit.md) is captured as a test marked `xfail` with the finding's ID. The suite runs with `xfail_strict`, so when a fix makes one of these tests pass, the run fails until its `xfail` marker is removed. That is how a fix proves it fixed the right thing.

To check that each of them still fails for the reason it names:

```bash
uv run pytest --runxfail -m finding
```

Since Phase 3 every finding with a test passes, so no `xfail` tests remain. The mechanism stays for new findings.

## Audit findings and their tests

| Finding | Test | State |
| --- | --- | --- |
| CORE-1 | `test_agent.py::test_the_model_is_told_about_its_tools` | passes (Phase 3) |
| SEC-1 | `test_commands.py`: `test_programs_off_the_allowlist_are_refused`, `test_paths_are_refused_as_programs`, `test_a_command_cannot_write_outside_the_workspace` | passes (Phase 2) |
| SEC-2 | `test_file_tools.py`: `test_sibling_folder_sharing_the_prefix_is_outside`, `test_symlink_out_of_the_workspace_is_refused`, `test_symlinked_file_out_of_the_workspace_cannot_be_read`, `test_dangling_symlink_out_of_the_workspace_is_refused` | passes (Phase 2) |
| SEC-3 | `vscode-extension/test/webview.test.ts` (the sidebar script renders a malicious file name as text), `html.test.ts` (CSP and escaping) | passes (Phase 2) |
| SEC-4 | `vscode-extension/test/paths.test.ts` | passes (Phase 2) |
| SEC-6 | `vscode-extension/test/messages.test.ts`, `manifest.test.ts` | passes (Phase 2) |
| PERF-1 | `test_budget.py`; `vscode-extension/test/context.test.ts` (no open editors are sent) | passes (Phase 3, agent and context side) |
| PERF-2 | `test_server.py`: streaming, `test_cancel_stops_a_chat_within_a_second`, `test_one_chat_at_a_time`, `test_serve_over_stdio` (several chats, one process); `vscode-extension/test/agentClient.test.ts` (one process for every chat, cancel, restart with backoff); the contract tests `test_protocol.py` and `protocol.test.ts` | passes (Phase 4) |
| PERF-3 | `test_cli.py::test_context_is_read_from_stdin`; `vscode-extension/test/agentClient.test.ts` (the agent's arguments are fixed; the context travels in the `chat` request) | passes (Phase 2, Phase 4) |
| CORE-3 | `vscode-extension/test/agentClient.test.ts` (the agent runs as `python -m lca serve --stdio` in the workspace folder, with no script path) | passes (Phase 4) |
| BUG-1 | Removed with the keyword backend ([ADR-0003](../docs/adr/0003-remove-keyword-backend.md)) | fixed by removal (Phase 3) |
| BUG-2 | `test_cli.py` imports the whole agent in a subprocess, in CI's fresh `uv sync --locked` environment | passes (fixed in Phase 0) |
| BUG-3 | `test_cli.py::test_ollama_unreachable_is_a_clear_failure`, `test_agent.py::test_model_errors_are_failures_with_a_clear_message`, `vscode-extension/test/agentClient.test.ts` (a crash, a missing interpreter or `lca` package, and JSON-RPC errors become messages that say what to do) | passes (Phase 3, Phase 4) |
| BUG-4 | Removed with the keyword agent ([ADR-0003](../docs/adr/0003-remove-keyword-backend.md)) | fixed by removal (Phase 3) |
| BUG-5 | `vscode-extension/test/html.test.ts` (the usage line, no mode selector; Open is per applied change); `integration/suite/review.test.ts` | passes (Phase 5) |
| BUG-6 | `test_agent.py::test_running_writes_nothing_but_the_requested_files`; the type errors are checked by mypy | passes (Phase 3) |
| BUG-7 | `vscode-extension/test/fuzzy.test.ts` (20,000 paths), `pathIndex.test.ts`, `webview.test.ts` (search messages, keyboard); `integration/suite/files.test.ts` (the index follows creates and deletes) | passes (Phase 5) |
| PERF-4 | `vscode-extension/test/manifest.test.ts` (no startup activation); `webview.test.ts` (entries are added and replaced, not re-rendered) | passes (Phase 5) |
| HYG-5 | The sidebar's script and styles are files that ESLint checks; `webview.test.ts` runs the script in jsdom | done (Phases 2 and 5) |
| Change review (ADR-0006) | `test_file_tools.py` (review mode), `test_server.py` (scripted end to end); `vscode-extension/test/changes.test.ts`; `integration/suite/review.test.ts` (nothing written before Apply, Ctrl+Z, Reject, conflicts, the diff editor) | passes (Phase 5) |
| HYG-2 | This suite replaces `tests/manual` | done |
| HYG-4 | `make check`: ruff, mypy, ESLint, tsc | done |

Not covered by a test yet, and why:

- **Parts of the extension's VS Code glue**: the progress notification, the command approval dialog and the status bar item's look. They are checked by hand with F5. The logic behind them lives in `vscode-extension/src/lib/`, which `npm test` covers with `node:test` and jsdom.
- **About the model or the machine: CORE-2 and PERF-1's timing.** A fake model cannot show them. The Phase 3 pull request records real runs; Phase 6's evaluation harness measures them properly.
- **About the repository, not the code: HYG-1, HYG-3, HYG-6, SEC-5, DOC-1, DOC-2, DOC-3.** CI's audit jobs cover SEC-5.
