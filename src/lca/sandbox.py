"""Confine file access to one workspace folder.

Every path is resolved to its real location, symlinks included, before it is
checked, so neither ``..``, a sibling folder that shares the workspace's
name as a prefix, nor a symlink can lead outside the workspace (audit
SEC-2). See ADR-0007.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

#: Folders the agent may never read or write: version control internals,
#: editor configuration that can run tasks, and installed dependencies.
DENIED_PARTS = frozenset({".git", ".hg", ".svn", ".vscode", ".idea", ".venv", "node_modules"})

DEFAULT_MAX_READ_BYTES = 256 * 1024
DEFAULT_MAX_WRITE_BYTES = 256 * 1024


class SandboxError(ValueError):
    """A path is outside the workspace, off limits, or too large."""


@dataclass(frozen=True)
class Workspace:
    """A folder the agent may read and write, and nothing outside it.

    Paths may be relative to ``root`` or absolute; either way they are
    resolved before use, and the resolved path is what gets read or written,
    so a symlink swapped in later cannot redirect the operation.
    """

    root: Path
    max_read_bytes: int = DEFAULT_MAX_READ_BYTES
    max_write_bytes: int = DEFAULT_MAX_WRITE_BYTES

    def __post_init__(self) -> None:
        root = Path(self.root).resolve(strict=True)
        if not root.is_dir():
            raise SandboxError(f"Workspace root is not a folder: {root}")
        object.__setattr__(self, "root", root)

    @classmethod
    def current(cls) -> Workspace:
        """The current working directory as the workspace."""
        return cls(Path.cwd())

    def resolve(self, path: str | os.PathLike[str]) -> Path:
        """Return the real path for ``path``, or raise SandboxError."""
        raw = os.fspath(path)
        if not raw or "\x00" in raw:
            raise SandboxError("Empty or invalid path.")
        candidate = Path(raw)
        if not candidate.is_absolute():
            candidate = self.root / candidate
        resolved = candidate.resolve(strict=False)
        if not resolved.is_relative_to(self.root):
            raise SandboxError(f"'{raw}' is outside the workspace.")
        denied = DENIED_PARTS.intersection(resolved.relative_to(self.root).parts)
        if denied:
            raise SandboxError(f"'{raw}' is inside '{sorted(denied)[0]}', which is off limits.")
        return resolved

    def relative(self, path: Path) -> str:
        """A resolved path, shown relative to the workspace root."""
        return path.relative_to(self.root).as_posix() or "."

    def read_text(self, path: str | os.PathLike[str]) -> str:
        """Read a UTF-8 text file inside the workspace."""
        target = self.resolve(path)
        size = target.stat().st_size
        if size > self.max_read_bytes:
            raise SandboxError(
                f"'{self.relative(target)}' is {size} bytes; the limit is {self.max_read_bytes}."
            )
        return target.read_text(encoding="utf-8")

    def encode(self, content: str) -> bytes:
        """``content`` as UTF-8, or SandboxError if it is over the write limit."""
        data = content.encode("utf-8")
        if len(data) > self.max_write_bytes:
            raise SandboxError(
                f"Content is {len(data)} bytes; the limit is {self.max_write_bytes}."
            )
        return data

    def write_text(self, path: str | os.PathLike[str], content: str) -> Path:
        """Write a UTF-8 text file inside the workspace, creating folders as needed."""
        data = self.encode(content)
        target = self.resolve(path)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        return target

    def list_dir(self, path: str | os.PathLike[str] = ".") -> list[str]:
        """Names in a folder inside the workspace, sorted, without off-limits folders."""
        target = self.resolve(path)
        return sorted(name for name in os.listdir(target) if name not in DENIED_PARTS)
