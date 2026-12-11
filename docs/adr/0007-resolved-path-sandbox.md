# ADR-0007: Confine file access by resolved real path

- Status: Accepted
- Date: 2026-12-11
- Phase: 2 (`fix/security-hardening`)
- Findings: SEC-2, SEC-4

## Context

The agent's file tools checked a path with `os.path.abspath(path).startswith(os.getcwd())` and a list of regular expressions (`src/utils/security.py`). The audit showed two escapes:

- `../proj-evil/x.txt` passes, because `/ws/proj-evil` starts with `/ws/proj`.
- A symlink inside the workspace leads anywhere, because `abspath` does not follow symlinks.

The extension had the same weakness in its own code: `@../../etc/passwd` was read into the prompt (SEC-4).

Phase 3 lets the model choose paths, and files it reads can carry instructions (prompt injection). So the check has to hold against a hostile path, not just a careless one.

## Decision

One rule, implemented twice: `src/sandbox.py` for the agent and `vscode-extension/src/lib/paths.ts` for the extension.

1. Resolve the path to its real location, following every symlink, including a dangling one at the end (`Path.resolve()` / `fs.realpathSync`).
2. It must be inside the workspace root's real path, compared by path components (`Path.is_relative_to` / `path.relative`), never as a string prefix.
3. No component may be `.git`, `.hg`, `.svn`, `.vscode`, `.idea`, `.venv` or `node_modules`. Writing a git hook, a VS Code task or a virtualenv script would run code later.
4. Read and write the resolved path, not the one given.
5. Cap reads and writes at 256 KiB.

## Alternatives considered

- **Keep the prefix check and add a separator** (`startswith(root + os.sep)`). It fixes the sibling case but not symlinks.
- **Open with `O_NOFOLLOW` or `openat2(RESOLVE_BENEATH)`.** The kernel would enforce containment with no race, but `openat2` is Linux-only and Python has no portable wrapper. Revisit if the agent ever runs on a shared machine.
- **A container or a separate user.** Strong, but too heavy for a VS Code extension on a laptop.

## Consequences

- A remaining race: a symlink created between the check and the write could redirect it. Only something already running inside the workspace could do that, and such a process could do worse anyway.
- The agent cannot read `.vscode/` or `.git/`, even harmlessly. If that is ever needed, add a read-only allowance; don't drop the rule.
- The Python and TypeScript copies must stay in step. Each has its own tests listing the same cases.
