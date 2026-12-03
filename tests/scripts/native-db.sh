#!/bin/sh
# Run DB suites on Windows/Linux without Docker. Creates a run-owned PostgreSQL 16
# cluster in a fresh temp dir on a free loopback port, one empty database per
# suite, and stops only that cluster (via its own data directory) on exit.
# Usage: sh tests/scripts/native-db.sh tests/gateway/upstream-tiers.test.ts [more.test.ts ...]
set -eu
[ "$#" -ge 1 ] || { echo 'Usage: native-db.sh <test file>...' >&2; exit 2; }
bin="${KIPS_PG_BIN:-/c/Program Files/PostgreSQL/16/bin}"
[ -x "$bin/initdb" ] || [ -x "$bin/initdb.exe" ] || { echo "PostgreSQL 16 binaries not found in $bin (set KIPS_PG_BIN)" >&2; exit 1; }
root=$(mktemp -d "${TMPDIR:-/tmp}/kips-native-db-XXXXXX")
data="$root/data"
started=''
cleanup() {
  trap - EXIT HUP INT TERM
  if [ -n "$started" ]; then "$bin/pg_ctl" -D "$data" -m fast -w -t 30 stop >/dev/null 2>&1 || echo "Could not stop the owned cluster at $data" >&2; fi
  # Remove only the directory this run created.
  [ -f "$root/.kips-owned" ] && rm -rf "$root"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
: > "$root/.kips-owned"
user="kips_$(node -e 'process.stdout.write(require("crypto").randomBytes(6).toString("hex"))')"
pass="$(node -e 'process.stdout.write(require("crypto").randomBytes(18).toString("hex"))')"
printf '%s\n' "$pass" > "$root/pw"
"$bin/initdb" -D "$data" -U "$user" --auth=scram-sha-256 --pwfile="$root/pw" --no-locale -E UTF8 >/dev/null
rm -f "$root/pw"
port=$(node -e 'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{process.stdout.write(String(s.address().port));s.close();})')
started=1
"$bin/pg_ctl" -D "$data" -l "$root/postgres.log" -o "-h 127.0.0.1 -p $port" -w -t 30 start >/dev/null
status=0
n=0
# Hard limits so a stuck suite can never hang a run (an agent once waited 1 h on a
# test file that left an open handle). --test-force-exit ends the run when tests
# finish even if handles remain; the watchdog stops only the node process this
# script started (retained PID), never anything found by name or port.
file_timeout="${KIPS_TEST_FILE_TIMEOUT:-300}"
for file in "$@"; do
  n=$((n + 1))
  db="suite_$n"
  PGPASSWORD="$pass" "$bin/createdb" -h 127.0.0.1 -p "$port" -U "$user" "$db"
  echo "== $file"
  TEST_DATABASE_URL="postgres://$user:$pass@127.0.0.1:$port/$db" node --import tsx --test --test-timeout=60000 --test-force-exit "$file" &
  child=$!
  # The watchdog must not hold this script's stdout/stderr open (a caller piping
  # into grep would otherwise wait for its sleep), and it stops its own sleep on TERM.
  ( trap 'kill "$sleeper" 2>/dev/null; exit 0' TERM
    sleep "$file_timeout" & sleeper=$!
    wait "$sleeper"
    if kill -0 "$child" 2>/dev/null; then : > "$root/timeout-$n"; kill "$child" 2>/dev/null; fi ) </dev/null >/dev/null 2>&1 &
  watchdog=$!
  if wait "$child"; then :; else status=1; fi
  kill "$watchdog" 2>/dev/null || :
  wait "$watchdog" 2>/dev/null || :
  if [ -f "$root/timeout-$n" ]; then echo "TIMEOUT: $file exceeded ${file_timeout}s; its own test process was stopped" >&2; status=1; fi
done
exit "$status"
