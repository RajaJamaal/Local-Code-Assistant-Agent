# Sample workspace

The folder that the development window opens when you press F5 in this repository (see `.vscode/launch.json` at the repository root). Try prompts such as:

- `list directory`
- `read file math_ops.py`
- `Create a file called notes.txt with content hello`

With the simple backend, avoid paths containing "ls" or "dir", such as `utils/`: it matches keywords inside words, so the request becomes a directory listing (audit BUG-1, fixed in Phase 3).

Two settings point the extension back at this repository:

- `.vscode/settings.json` sets `localCodeAssistant.cliPath` to the repository's CLI.
- The launch configuration sets `LOCAL_CODE_ASSISTANT_PYTHON` to the repository's `.venv`, which the default `localCodeAssistant.pythonPath` reads.

Phase 4 of the roadmap packages the agent, so this wiring goes away. Files the assistant creates here are ignored by git.
