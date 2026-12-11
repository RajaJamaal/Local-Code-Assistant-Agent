# ADR-0010: The extension reads Ollama's status over HTTP itself

- Status: Accepted
- Date: 2026-12-11
- Phase: 5 (`feat/extension-ux`)
- Findings: none directly; the roadmap's status bar item and model picker

## Context

The roadmap asks for a status bar item that shows whether Ollama runs and whether the model is installed and loaded, and for a picker that lists installed models. Until now the user found out that Ollama was down or the model was missing only by sending a request and reading the error.

The agent already talks to Ollama, but it runs as a child process that starts when the sidebar opens or a request is sent (ADR-0005). It cannot report anything before it starts, and a crashed agent says nothing about Ollama.

## Decision

**The extension asks Ollama directly.** `src/lib/ollama.ts` reads three endpoints with GET requests and nothing else:

- `/api/version`: is the server running.
- `/api/tags`: which models are installed.
- `/api/ps`: which models are loaded.

It never pulls, deletes or loads a model, so it cannot download anything (downloads need the maintainer's approval). The HTTP call is passed in, so the module is tested without Ollama, and the integration tests run against a stub Ollama API.

**When it checks.** At activation, every 30 seconds while the window has focus, when the window regains focus, after each request, and when the URL or model setting changes. A check times out after 3 seconds.

**Which server.** It follows the agent's rule: the new `localCodeAssistant.ollamaUrl` setting, then `OLLAMA_HOST`, then `http://127.0.0.1:11434`. Only `http` and `https` URLs without credentials are used. The setting is machine-scoped like `pythonPath`, so a workspace cannot point the extension, or the agent, at a server of its choosing. When it is set, the extension passes it to the agent in `initialize`.

**The picker changes the sidebar's model.** It does not change the `localCodeAssistant.model` setting. The sidebar's model field and the picker are one choice, and they stay in step.

## Alternatives considered

- **A `status` method in the agent protocol.** The status would come from one place, but it would need the agent running, which costs a Python start and imports. It would also say nothing when the agent itself is the problem.
- **Run `ollama list`.** It needs the `ollama` program on the `PATH` of the machine running VS Code, which is not true for a remote Ollama server, and it has no equivalent of `/api/ps`.
- **No polling, only after requests.** The item would go stale when Ollama stops or a model is pulled in a terminal. A GET to a local server every 30 seconds costs nothing measurable, and the check pauses while the window is in the background.

## Consequences

- The user sees "Ollama offline" or "model not installed" with what to do before sending a request.
- There are two places that know Ollama's URL rule, the extension and `lca.agent.models.ollama_url`. Both are tested, and `docs/vscode.md` states the rule.
- The status bar item appears once the extension activates (the sidebar or a command), not at VS Code start, because the extension no longer activates on startup (PERF-4).
