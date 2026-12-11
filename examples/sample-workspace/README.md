# Sample workspace

The folder that the development window opens when you press F5 in this repository (see `.vscode/launch.json` at the repository root). Try prompts such as:

- `list directory`
- `read file math_ops.py`
- `Create a file called notes.txt with content hello`

With the simple backend, avoid paths containing "ls" or "dir", such as `utils/`: it matches keywords inside words, so the request becomes a directory listing (audit BUG-1, fixed in Phase 3).

The launch configuration points the extension back at this repository through two environment variables, which the default settings read:

- `LOCAL_CODE_ASSISTANT_PYTHON`: the repository's `.venv` Python, for `localCodeAssistant.pythonPath`.
- `LOCAL_CODE_ASSISTANT_CLI`: the repository's CLI, for `localCodeAssistant.cliPath`.

They are not workspace settings, because a workspace cannot set either: both name a program to run (audit SEC-6).

Phase 4 of the roadmap packages the agent, so this wiring goes away. Files the assistant creates here are ignored by git.
