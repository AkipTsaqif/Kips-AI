Vault slug: kips-ai

# Local process ownership

These rules apply to every agent, subagent and test helper working in this repository. Pi and unrelated user jobs run under `node` (`node.exe` on Windows) on these workstations.

- Never stop processes by executable name, command-line pattern or port. A listener on a test port does not belong to this task merely because the port matches.
- Prefer loopback listeners bound to port `0`. Where a fixed port is required, fail if it is occupied; do not reuse or stop the existing service.
- Close only a server, browser, or child process the current task started, using its retained handle. For PID-based cleanup, verify the PID and start time against the child recorded at launch. If ownership is uncertain after an interruption, leave the process alone and report it.
- Use fresh disposable databases. Stop a test database only via its own newly created cluster directory or verified run-owned container ID. Never clean up other worktrees or existing databases.
- The global read-only database rule (SELECT only, no DDL or migrations) does not apply to the disposable databases created by `tests/scripts/native-db.sh` or `tests/scripts/disposable-db.sh`. Tests may write to them, apply migrations to them, and drop schemas in them. Writing migration files in `db/migrations/` is source-code work and is allowed. Never connect to any other database: not the owner's installed PostgreSQL service, not production, not a shared database.

# Bounded runs (no silent hangs)

An agent once sat idle for an hour because a test kept an open handle and `node --test` never exited. Every agent and helper must follow these rules:

- Wrap every long command in `timeout`: `timeout 900 <cmd>` for test suites, `timeout 300 <cmd>` for builds/installs. Never run a command that can wait forever (servers, watchers, `npm run local`, `vite`, interactive tools) in the foreground.
- Run DB suites only through `sh tests/scripts/native-db.sh <files>` (Windows) or `tests/scripts/disposable-db.sh` (Docker). `native-db.sh` already uses `--test-force-exit` and a per-file watchdog (`KIPS_TEST_FILE_TIMEOUT`, default 300 s). Pure tests: `timeout 300 node --import tsx --test --test-force-exit <files>`.
- Run at most ~5 DB test files per command so a failure shows up quickly, and never repeat an identical failing command more than twice — read the error and change something instead.
- Tests must close every server, socket, pool, timer and stream they open (`after()` hooks, retained handles, `unref()` on intervals).
- Commit working progress early and often on the worktree branch, so stopping an agent never loses work.
- If a command times out, report it with the test file name instead of retrying the same command.
