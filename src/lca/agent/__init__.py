"""The agent: a LangGraph loop over a small local model and workspace tools."""

from lca.agent.loop import Agent, AgentConfig, AgentEvent, AgentResult
from lca.agent.strategies import STRATEGIES

__all__ = ["STRATEGIES", "Agent", "AgentConfig", "AgentEvent", "AgentResult"]
