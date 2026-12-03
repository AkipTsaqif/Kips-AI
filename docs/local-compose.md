# Local Compose stack

This is a disposable, local-only stack for the fixture gateway and portal. It is not a production startup path and it does not contact Google, email, ShopeePay, a model provider, or any live payment provider. The synthetic QRIS value is for tests and demos only; it is not payable.

The production lockout is unchanged: `apps/api/src/server.ts` still refuses to start the fixture gateway. Compose starts `scripts/local/compose.ts` instead.

## What the stack runs

- `app`: the built portal and local fixture API in the application image.
- `db`: a private `postgres:16-alpine` service on the Compose network.
- `kips_local_pgdata`: the only persistent volume, mounted only at PostgreSQL's data directory.

PostgreSQL has no host port mapping. The application listens on port `4178` inside its container and is published only on the host loopback address. The default browser URL is `http://127.0.0.1:4178`.

Do not point this stack at a shared PostgreSQL server, another Compose project, or an existing application service. `KIPS_LOCAL_DB_URL` intentionally uses the private Compose hostname `db` and is set by `compose.yaml`.

## Prerequisites

- Docker Desktop with Compose v2, running locally.
- Node.js 24 or newer for generating the local values.
- A checkout at the repository root.

Run all commands below from the repository root. These commands do not use `.env` files, and no production secrets are needed.

## Start on Windows PowerShell

Generate a temporary password and auth secret in the current PowerShell process. The values use Node's cryptographic random-byte generator and are not committed to disk:

```powershell
$env:KIPS_LOCAL_PASSWORD = (node -e "console.log(require('node:crypto').randomBytes(24).toString('base64url'))").Trim()
$env:KIPS_LOCAL_AUTH_SECRET = (node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))").Trim()
$env:KIPS_LOCAL_PORT = '4178'

docker compose up --build
```

Leave that terminal running and open `http://127.0.0.1:4178`. The local password is used by the fixture setup for local accounts; the auth secret signs local sessions. Keep these values across restarts of the same volume. Re-generating the environment values does not reset the passwords already stored for the seeded accounts. They are required: Compose fails before starting the app when either is missing.

To use another **loopback host port**, change only `KIPS_LOCAL_PORT`; the container remains on port `4178`:

```powershell
$env:KIPS_LOCAL_PORT = '14178'
docker compose up --build
# Open http://127.0.0.1:14178
```

Use a numeric, unoccupied host port. The host side is always `127.0.0.1`; do not replace it with `0.0.0.0` or a LAN address. `KIPS_LOCAL_ORIGIN` is passed to the app as `http://127.0.0.1:<KIPS_LOCAL_PORT>` while the app continues to listen internally on `4178`.

The equivalent POSIX setup is:

```sh
export KIPS_LOCAL_PASSWORD="$(node -e "console.log(require('node:crypto').randomBytes(24).toString('base64url'))")"
export KIPS_LOCAL_AUTH_SECRET="$(node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))")"
export KIPS_LOCAL_PORT=4178
docker compose up --build
```

## Stop without deleting local data

Press Ctrl-C in the foreground terminal, or from another terminal run:

```powershell
docker compose stop
```

`docker compose down` also removes the containers and network but preserves the named PostgreSQL volume unless `-v` is supplied. Do not use `docker compose down -v`, `docker volume prune`, or broad container cleanup for this stack: those commands can delete data that does not belong to this task. The named volume is intentionally retained between local starts.

## Backup/restore rehearsal

`scripts/local/backup-restore.ps1` performs a run-owned rehearsal without changing the source database:

1. It accepts only the `db` container returned by this checkout's `docker compose ps -q db` and checks that it is the running local PostgreSQL service.
2. It creates a custom-format `pg_dump` in the source container and copies that dump to a temporary Windows directory.
3. It starts a **new**, uniquely named `postgres:16-alpine` container with a run-specific ownership label. The rehearsal container has no host port and no volume.
4. It restores the dump into that empty database; it never uses `--clean` or overwrites an existing database.
5. It exports and byte-compares the actual positive funded balances, the complete billing ledger, and all paid payment orders from the source and restored databases.
6. It removes only the newly created, ownership-verified rehearsal container and temporary files. The Compose database, its named volume, and the user's data are left in place.

For a meaningful rehearsal, first use the local fixture flow to create at least one approved synthetic top-up and a completed fixture call. Then, while the Compose stack is running, invoke the script safely from PowerShell:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\local\backup-restore.ps1
```

A successful run prints the backup size, the three matched snapshots, and a final `Backup/restore rehearsal passed` message. An empty local database is still valid for checking the mechanics, but it does not exercise funded balances, ledger entries, or paid orders. The script never contacts a provider and does not stop processes by name, port, or broad container pattern.

If the script is interrupted, it does not guess ownership. Check the run-specific container shown in the error and remove it only after verifying its `kips.local.backup-restore` label matches that run. Do not remove unrelated containers or volumes.

## Local-only boundaries

- The database URL inside the app is `postgres://kips_local:kips_local@db:5432/kips_local`; it is not a host-loopback or external database URL.
- The only published port is the loopback application port. PostgreSQL is reachable only by the app on the private Compose network.
- The app image contains the built `dist/web`, migrations, local scripts, synthetic QRIS helper, API sources, and installed Node dependencies needed by `node --import tsx scripts/local/compose.ts`.
- Do not add real QRIS payloads, provider credentials, SMTP settings, OAuth credentials, or live upstream configuration to this stack.
