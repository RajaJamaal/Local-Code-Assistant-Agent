"""The token budget (lca/agent/budget.py), on its own and inside the agent."""

from pathlib import Path

from langchain_core.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage

from lca.agent import AgentConfig
from lca.agent.budget import CHARS_PER_TOKEN, REMOVED, TokenBudget, estimate_tokens
from tests.fakes import FakeChatModel, action, final


def test_estimate_is_rounded_up():
    assert estimate_tokens("") == 0
    assert estimate_tokens("x") == 1
    assert estimate_tokens("x" * 35) == 10


def test_fit_keeps_short_text_and_cuts_long_text_with_a_note():
    budget = TokenBudget()
    assert budget.fit("short", 10, "Context") == "short"
    cut = budget.fit("y" * 1000, 100, "Context")
    assert len(cut) <= 100 * CHARS_PER_TOKEN
    assert cut.startswith("yyy")
    kept = cut.index("\n")
    assert cut.endswith(f"budget; {1000 - kept} characters left out]")
    assert "[Context cut here to fit the token budget;" in cut


def _conversation(result_size: int, results: int) -> list:
    messages = [SystemMessage(content="system"), HumanMessage(content="task")]
    for i in range(results):
        args = {"file_path": f"f{i}.py", "content": "c" * result_size}
        messages.append(
            AIMessage(content="", tool_calls=[{"name": "write_file", "args": args, "id": f"c{i}"}])
        )
        messages.append(
            ToolMessage(content="r" * result_size, name="read_file", tool_call_id=f"c{i}")
        )
    return messages


def test_a_conversation_that_fits_is_not_changed():
    messages = _conversation(100, 3)
    assert TokenBudget().trim(messages) == messages


def test_the_oldest_results_go_first_and_the_ends_stay():
    budget = TokenBudget(context_window=2000, max_output_tokens=500)
    messages = _conversation(1000, 4)  # 8 long messages of about 290 tokens each
    trimmed = budget.trim(messages)

    assert trimmed[:2] == messages[:2]
    assert trimmed[-1] == messages[-1]
    assert trimmed[3].content == REMOVED
    assert isinstance(trimmed[2], AIMessage)
    assert trimmed[2].tool_calls[0]["args"] == {"file_path": "f0.py", "content": REMOVED}
    assert trimmed[-2] == messages[-2]
    total = sum(estimate_tokens(str(m.content)) + 4 for m in trimmed)
    assert total <= budget.max_prompt_tokens + 300  # within one long message


def test_long_context_is_cut_before_it_reaches_the_model(make_agent):
    model = FakeChatModel(responses=[final("ok")])
    agent = make_agent(model, budget=TokenBudget(max_context_tokens=50))
    result = agent.run("Explain", context="z" * 10_000)
    sent = model.calls[0][1].text
    assert len(sent) < 300
    assert "cut here to fit the token budget" in sent
    assert result.events[0].kind == "context_cut"
    assert result.events[0].data == {"tokens": 2858, "limit": 50}


def test_long_tool_results_are_cut(make_agent, workspace: Path):
    (workspace / "big.py").write_text("# line\n" * 5_000)
    model = FakeChatModel(responses=[action("read_file", file_path="big.py"), final("ok")])
    make_agent(model, budget=TokenBudget(max_observation_tokens=100)).run("Read big.py")
    observation = model.calls[1][-1].text
    assert len(observation) < 100 * CHARS_PER_TOKEN + 50
    assert "[Result cut here" in observation


def test_the_default_budget_fits_the_model_window():
    budget = AgentConfig().budget
    assert budget.max_context_tokens + budget.max_observation_tokens < budget.max_prompt_tokens
