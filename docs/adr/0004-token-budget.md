# ADR-0004: Send a token budget, not whole editors

- Status: Accepted
- Date: 2026-12-11
- Phase: 3 (`feat/agent-core`)
- Findings: PERF-1

## Context

The extension sent the full text of every visible editor, up to 8,000 characters each, plus every `@` file, as a system message to a model with a 4,096-token window, and killed the request after 60 seconds (PERF-1). On the target laptop (Intel Core i5-8350U, no GPU) the model reads prompts at about 14 tokens per second (measured again for this decision: 475 tokens in 34 s, 470 in 33 s). Two open editors were about the size of the whole window and took minutes before the first output token, so in normal use every request timed out.

Two facts shape the fix:

- **Prompt size is latency.** Every 1,000 tokens costs about 70 seconds.
- **Ollama reuses the start of the previous prompt.** It keeps the last prompt in its cache, so a prefix that stays the same, byte for byte, is processed once. In an agent run, each step repeats the previous prompt and adds to it: on the development machine the second step of a task processed only its new tokens and took 9 s instead of 22 s.

## Decision

**What the extension sends.** Only what the user asks for: `@` files and folders, notes from the Context field, and the selection in the active editor. Open editors are not sent. The agent reads more with its tools when it needs to.

**The budget** (`lca/agent/budget.py`), with defaults for phi4-mini:

| Limit | Tokens |
| --- | --- |
| Context window (`num_ctx`) | 4,096 |
| Reply (`num_predict`), which must hold any file the model writes | 1,024 |
| Context sent with a task (`--context-tokens`) | 1,024 |
| One tool result | 1,024 |

Text over a limit is cut, with a note telling the model what was left out. When the conversation no longer fits the window less the reply, the oldest tool results and the long arguments of earlier actions are replaced by a short note. The system message, the task and the latest message are never cut.

**Prompt layout.** The system message depends only on the tools and the strategy, so it is identical on every request; the context and the task follow in the first user turn. Earlier messages are changed only when the conversation would not fit, because any change ends the prefix Ollama can reuse.

**Token estimate.** Characters divided by 3.5. phi4-mini measured 4.2 characters per token on English prose and on Python code (2,000 characters each), so the estimate runs about 20% high, a safety margin. No tokenizer is loaded.

## Alternatives considered

- **Keep sending open editors, with a smaller cap per editor.** Still minutes for little gain: the agent can read the file itself, and only when the task needs it.
- **Count tokens with the model's tokenizer.** Exact, but it adds a dependency and a download per model, for limits that are estimates anyway.
- **Summarise long context with the model.** Doubles the number of slow model calls.
- **Retrieval (embeddings over the workspace).** Worth evaluating later; it needs an embedding model and an index, and Phase 6 has to show it helps a 3.8B model.

## Consequences

- A task with no context starts in about 20 seconds on a cold cache and 5 to 10 seconds once the system prompt is cached.
- A large `@` file is cut to about 3,500 characters; the model sees a note saying so and can read the file with `read_file` instead.
- The limits fit phi4-mini's 4,096-token window. A model with a larger window needs a different `TokenBudget`, which Phase 4's `lca doctor` can read from Ollama.
- The 60-second limit in the extension rises to 300 seconds; Phase 4 removes it in favour of streaming and a Stop button.
