# ADR-0008: Run commands from an allowlist, without a shell, after approval

- Status: Accepted
- Date: 2026-12-11
- Phase: 2 (`fix/security-hardening`)
- Findings: SEC-1

## Context

`execute_command` ran model-written text with `subprocess.run(command, shell=True)` after a substring blocklist. The audit showed:

- `rm -r -f /` passed the blocklist.
- `echo x > ../outside/marker.txt` wrote outside the workspace.
- The blocklist refused `git add .`, because "add" contains "dd".

A blocklist over shell syntax cannot be made safe: the shell has too many ways to say the same thing. Once Phase 3 gives the model tools, any text it reads could become a command.

## Decision

`run_command` (`src/tools/commands.py`) replaces it:

- **No shell.** The model gives a program name and a list of arguments. They go to `subprocess.run` as a list, so `>`, `;`, `&&` and `$(…)` are plain arguments.
- **An allowlist of program names**, by default `python`, `python3`, `pytest`, `ruff`, `mypy`, `git`, `node` and `npm`. A path (`./x`, `/bin/sh`) is refused. The program is found on `PATH` with `shutil.which`.
- **Approval for every command.** The runner calls an approver with the exact argument list. The default approver refuses everything. Phase 4 connects it to an approval dialog in the extension that shows the command.
- **Off by default.** `run_command` is not in the agent's tool list; a caller must build it with an approver.
- **Limits.** It runs in the workspace root with stdin closed, a 60-second timeout and output capped at 64 KiB.

## Alternatives considered

- **A better blocklist.** Rejected for the reason above.
- **No command tool at all.** Safest, but running tests is a large part of what a coding agent is for.
- **Allowlisted programs without approval.** `python -c …`, `npm run …` and `git` (through hooks and aliases) can run anything. The allowlist narrows what the model asks for; approval is the actual safeguard.

## Consequences

- The user sees and approves each command, so the agent is slower to use for long tool chains. Phase 4 can add "allow this exact command for this session" if that becomes tiresome.
- An approved command can still touch files outside the workspace, for example `python -c "open('../x', 'w')"`. The approval dialog has to show the full command, and the user is the judge.
- Commands that need a shell (pipes, globbing) are not possible. The model has to call the program directly.
