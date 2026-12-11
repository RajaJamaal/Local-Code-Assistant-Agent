# ADR-0002: Call tools through constrained JSON by default

- Status: Accepted
- Date: 2026-12-11
- Phase: 3 (`feat/agent-core`)
- Findings: CORE-1, CORE-2

## Context

The agent never told the model its tools existed (CORE-1), so every reply was a chat answer. Binding them is not enough with the target model. The audit probed `phi4-mini:3.8b` on Ollama 0.18 (CORE-2):

| Method | Correct tool calls |
| --- | --- |
| Native tool calling, `ChatOllama(...).bind_tools(tools)` | 0 of 3: the call arrives as plain text in the wrong shape, with placeholder paths |
| Ollama structured output with optional arguments | 0 of 4: the right action, but the model ends the object before the arguments |
| Structured output, one `anyOf` branch per tool, the action a constant, every argument required | 4 of 4 |

Ollama's chat template for phi4-mini also renders earlier tool calls as broken JSON, which would confuse a multi-step conversation.

## Decision

Tool calling is a pluggable strategy (`lca/agent/strategies.py`), chosen with `--strategy` or the extension's `toolCalling` setting.

- **`constrained`, the default.** Each model step is decoded under a JSON schema built from the tool definitions: an `anyOf` with one branch per tool plus a `final_answer` branch; `action` first and a constant; every argument required; no other properties. The history shows earlier actions as the JSON the model wrote and tool results as user turns, never as native tool messages.
- **`native`.** `bind_tools`, and the model's own tool calls; a reply without one is the final answer. For models whose tool calls Ollama parses reliably.

Either way the system prompt lists every action with its arguments and a one-line description. An unparseable reply, an unknown action or wrong arguments are reported back to the model as an error and count against the error budget.

## Alternatives considered

- **Native tool calls only.** 0 of 3 with the target model.
- **Free-text ReAct parsing** ("Action: …, Action Input: …"). Nothing constrains the output, so a small model drifts from the format; the schema makes malformed actions impossible rather than unlikely.
- **A JSON schema with optional arguments.** It measured 0 of 4.
- **Choosing the strategy per model automatically (`auto`).** Planned once the Phase 6 evaluation shows which models work with which strategy; until then the choice is explicit.

## Consequences

- Validated on the development machine: `lca run` creates `hello.py`, adds `add(a, b)` to `utils/math_ops.py` and summarises a README, each in 2 steps and under 40 seconds (see the Phase 3 pull request). The sample is small; Phase 6 measures properly.
- One action per step: the model cannot request two tools at once. With a 3.8B model that is a feature.
- The schema grows with each tool, and the grammar Ollama builds from it constrains decoding. Keep the tool set small.
- The model writes code inside a JSON string, so it has to escape newlines and quotes. phi4-mini did so correctly in every run so far; the evaluation should watch for it.
