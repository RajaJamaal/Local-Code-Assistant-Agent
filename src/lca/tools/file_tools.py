"""File tools for the agent, confined to the workspace by lca/sandbox.py.

Each tool returns text for the model: the result, or a message starting
with ``Error:``. Commands are not here: see lca/tools/commands.py, which
is off by default.
"""

from langchain_core.tools import tool

from lca.sandbox import SandboxError, Workspace


@tool
def read_file(file_path: str) -> str:
    """Read a UTF-8 text file in the workspace and return its content."""
    try:
        return Workspace.current().read_text(file_path)
    except SandboxError as exc:
        return f"Error: {exc}"
    except FileNotFoundError:
        return f"Error: File '{file_path}' not found."
    except IsADirectoryError:
        return f"Error: '{file_path}' is a folder."
    except (OSError, UnicodeDecodeError) as exc:
        return f"Error reading '{file_path}': {exc}"


@tool
def write_file(file_path: str, content: str) -> str:
    """Write a UTF-8 text file in the workspace, creating folders as needed."""
    try:
        Workspace.current().write_text(file_path, content)
    except SandboxError as exc:
        return f"Error: {exc}"
    except OSError as exc:
        return f"Error writing '{file_path}': {exc}"
    return f"Successfully wrote to '{file_path}'"


@tool
def list_directory(directory_path: str = ".") -> str:
    """List the names in a folder of the workspace."""
    try:
        names = Workspace.current().list_dir(directory_path)
    except SandboxError as exc:
        return f"Error: {exc}"
    except FileNotFoundError:
        return f"Error: Directory '{directory_path}' not found."
    except NotADirectoryError:
        return f"Error: '{directory_path}' is not a folder."
    except OSError as exc:
        return f"Error listing '{directory_path}': {exc}"
    return f"Directory '{directory_path}':\n" + "\n".join(names)


#: The tools offered to the agent. run_command is deliberately absent: it
#: needs an approver, which Phase 4 provides.
tools = [read_file, write_file, list_directory]
