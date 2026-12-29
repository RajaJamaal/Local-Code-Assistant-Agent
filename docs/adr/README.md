# Architecture Decision Records

Each record explains one significant decision: its context, what was decided, the evidence, the alternatives and the consequences. [architecture.md](../architecture.md) shows how they fit together. A new record copies [template.md](template.md) and takes the next number.

| ADR | Decision | Status | Phase |
| --- | --- | --- | --- |
| [0001](0001-uv-pyproject-lockfile.md) | Manage Python dependencies with uv, pyproject.toml and a lockfile | Accepted | 0 |
| [0002](0002-constrained-json-tool-calling.md) | Call tools through constrained JSON by default | Accepted | 3 |
| [0003](0003-remove-keyword-backend.md) | Remove the keyword "simple" backend | Accepted | 3 |
| [0004](0004-token-budget.md) | Send a token budget, not whole editors | Accepted | 3 |
| [0005](0005-agent-server-json-rpc-stdio.md) | Run one agent process per window, speaking JSON-RPC over stdio | Accepted | 4 |
| [0006](0006-review-changes-before-applying.md) | The extension applies the agent's changes after review | Accepted | 5 |
| [0007](0007-resolved-path-sandbox.md) | Confine file access by resolved real path | Accepted | 2 |
| [0008](0008-run-commands-allowlist-approval.md) | Run commands from an allowlist, without a shell, after approval | Accepted | 2 |
| [0009](0009-markdown-answers-in-the-sidebar.md) | Render answers as Markdown with markdown-it, raw HTML off | Accepted | 5 |
| [0010](0010-extension-reads-ollama-status.md) | The extension reads Ollama's status over HTTP itself | Accepted | 5 |
| [0011](0011-evaluation-harness.md) | Measure the agent with checked tasks, fixed seeds and intervals | Accepted | 6 |
| [0012](0012-one-local-model-qwen3.md) | Ship one local model, qwen3:4b, with constrained JSON and thinking off | Accepted | 6 |
| [0013](0013-guard-the-agent-in-the-grammar.md) | Guard the agent by what the grammar offers, and check its Python | Accepted; the gate's place in the prompt, and its cost, are revised by [ADR-0014](0014-cache-the-gate-and-hold-the-answer.md) | 7 |
| [0014](0014-cache-the-gate-and-hold-the-answer.md) | Keep the request gate in the cached prompt, and hold back the answer while changed Python is broken | Accepted | 7 follow-up |
| [0015](0015-history-per-workspace.md) | Keep the history per workspace, and the settings for every window | Accepted | 8 follow-up |
| [0016](0016-show-a-run-as-a-timeline.md) | Show a run as a timeline, and keep every run in the history | Accepted | 10 |
| [0017](0017-measure-review-mode.md) | Measure the agent in review mode, and quote the line of each reported problem | Accepted | 9 prerequisite |
| [0018](0018-say-a-proposed-change-is-done.md) | Tell the model that a proposed change is done | Accepted; its reply gains "in a diff" in [ADR-0019](0019-say-the-user-sees-a-diff.md) | 9 prerequisite |
| [0019](0019-say-the-user-sees-a-diff.md) | Tell the model that the user sees its change in a diff | Accepted | 9 prerequisite |
| [0020](0020-check-what-the-answer-says.md) | Check what the answer says, and report it apart from the pass rate | Accepted | After 0.2.0 |
| [0021](0021-keep-the-review-reply.md) | Keep the review reply, and leave the overclaim to the change card | Accepted | After 0.2.0 |
| [0022](0022-refuse-a-nul-character.md) | Refuse file text that has a NUL character | Accepted | After 0.2.0 |
| [0023](0023-keep-proposals-across-reloads.md) | Keep proposed changes across reloads, in the workspace's storage | Accepted | 12a |
| [0024](0024-ask-and-edit-modes.md) | Ask and Edit modes, with Ask set by the user as the gate's lock | Accepted | 12b |
| [0025](0025-report-a-change-not-saved.md) | Count a change VS Code did not save as applied, and say it is not saved | Accepted | 12b follow-up |
| [0026](0026-keep-command-answers-in-the-timeline.md) | Keep the command dialog modal, and record each answer in the run's timeline | Accepted | 12c |
| [0027](0027-composer-at-the-bottom.md) | Pin the composer below the transcript, and keep developer settings in settings.json | Accepted | 11a |
| [0028](0028-composer-chips-keys-and-an-explicit-selection.md) | The composer's chips and keys, and a selection sent only when added | Accepted | 11b |
