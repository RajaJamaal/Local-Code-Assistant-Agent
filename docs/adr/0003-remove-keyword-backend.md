# ADR-0003: Remove the keyword "simple" backend

- Status: Accepted
- Date: 2026-12-11
- Phase: 3 (`feat/agent-core`)
- Findings: BUG-1, BUG-4, HYG-3

## Context

Besides the LangGraph agent, the repository had two keyword-matching agents and three CLIs (HYG-3):

- The CLI's `--backend simple` chose an action with `keyword in query`. The keywords included `ls` and `dir`, which match inside "tools", "else" and "models", and the editor context was prepended to the query first, so almost any request with a file open became a directory listing (BUG-1).
- `simple_agent_improved.py` took file names and contents from the lowercased prompt, and guessed the file name as the word after "file" (BUG-4): "Create a README.md file with content # My Project" created a file named `with`.

Every file operation that seemed to work in manual testing came from these agents, which hid that the real agent could not call tools (CORE-1). They were also the only way to run the CLI without Ollama, which is why they survived.

## Decision

Remove both keyword agents, the `--backend` option, and the three scripts in `scripts/cli/`. One agent and one command remain: `lca run` and `lca chat` (also `python -m lca`).

What the simple backend was used for is covered otherwise:

- Tests use `FakeChatModel`, which drives the real agent loop with scripted replies.
- Working on the extension without Ollama: `LCA_MOCK_MODEL=1` makes the agent answer at once by echoing the task, through the same loop and output format.

## Alternatives considered

- **Fix the keyword router** with word boundaries and no context in the match. It still could not handle "add a function to this file", and it would keep a second code path to maintain and test.
- **Keep it as a fallback when Ollama is down.** A fallback that silently does something different is worse than a clear error, which the agent now gives (BUG-3).

## Consequences

- The extension's Backend and Mode controls go; the extension offers the tool-calling strategy instead (ADR-0002).
- The tests that captured BUG-1 and BUG-4 go with the code they tested.
- Without Ollama, nothing useful happens: by design, and the error says how to start it.
