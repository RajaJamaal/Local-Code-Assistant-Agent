# Sample workspace

The folder that the development window opens when you press F5 in this repository (see `.vscode/launch.json` at the repository root). Try tasks such as:

- `Create a file hello.py that prints 'Hello, world!'`
- `Add a function add(a, b) to math_ops.py`
- `Read README.md and summarise it in two sentences`

The launch configuration sets `LOCAL_CODE_ASSISTANT_PYTHON` to the repository's `.venv` Python, which the default `localCodeAssistant.pythonPath` reads. It is not a workspace setting, because a workspace cannot choose which program the extension runs (audit SEC-6).

Files the assistant creates here are ignored by git.
