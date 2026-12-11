"""File tools for the agent, confined to one workspace by lca.sandbox.

Each tool returns text for the model: the result, or a message starting
with ``Error:``. Commands are not here: see lca.tools.commands, which is off
by default.
"""

from __future__ import annotations

from langchain_core.tools import BaseTool, StructuredTool

from lca.sandbox import SandboxError, Workspace


def make_file_tools(workspace: Workspace) -> list[BaseTool]:
    """The file tools offered to the agent, bound to ``workspace``.

    ``run_command`` is deliberately absent: it needs an approver, which
    Phase 4 provides.
    """

    def list_directory(directory_path: str) -> str:
        """List the files and folders in a folder of the project. Use "." for the top."""
        try:
            names = workspace.list_dir(directory_path)
        except SandboxError as exc:
            return f"Error: {exc}"
        except FileNotFoundError:
            return f"Error: Directory '{directory_path}' not found."
        except NotADirectoryError:
            return f"Error: '{directory_path}' is not a folder."
        except OSError as exc:
            return f"Error listing '{directory_path}': {exc}"
        return f"Directory '{directory_path}':\n" + "\n".join(names)

    def read_file(file_path: str) -> str:
        """Read a text file in the project and return its content."""
        try:
            return workspace.read_text(file_path)
        except SandboxError as exc:
            return f"Error: {exc}"
        except FileNotFoundError:
            return f"Error: File '{file_path}' not found."
        except IsADirectoryError:
            return f"Error: '{file_path}' is a folder."
        except (OSError, UnicodeDecodeError) as exc:
            return f"Error reading '{file_path}': {exc}"

    def write_file(file_path: str, content: str) -> str:
        """Create or replace a text file in the project with the complete content given."""
        try:
            workspace.write_text(file_path, content)
        except SandboxError as exc:
            return f"Error: {exc}"
        except OSError as exc:
            return f"Error writing '{file_path}': {exc}"
        return f"Successfully wrote to '{file_path}'"

    return [StructuredTool.from_function(f) for f in (list_directory, read_file, write_file)]
