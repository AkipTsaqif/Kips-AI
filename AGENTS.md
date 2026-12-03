Vault slug: kips-ai

# Local process ownership

These rules apply to every agent, subagent and test helper working in this repository. Pi and unrelated user jobs run under `node` (`node.exe` on Windows) on these workstations.

- Never stop processes by executable name, command-line pattern or port. A listener on a test port does not belong to this task merely because the port matches.
- Prefer loopback listeners bound to port `0`. Where a fixed port is required, fail if it is occupied; do not reuse or stop the existing service.
- Close only a server, browser, or child process the current task started, using its retained handle. For PID-based cleanup, verify the PID and start time against the child recorded at launch. If ownership is uncertain after an interruption, leave the process alone and report it.
- Use fresh disposable databases. Stop a test database only via its own newly created cluster directory or verified run-owned container ID. Never clean up other worktrees or existing databases.
