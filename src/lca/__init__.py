"""Local Code Assistant: a coding agent for a small local model served by Ollama."""

from importlib.metadata import PackageNotFoundError, version

try:
    #: The installed package's version, from pyproject.toml, so that
    #: ``lca --version``, ``lca doctor`` and the server report the release.
    __version__ = version("local-code-assistant")
except PackageNotFoundError:  # pragma: no cover - run from a source tree, not installed
    __version__ = "0+unknown"
