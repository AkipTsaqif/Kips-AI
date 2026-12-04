#!/bin/sh
# Disposable local demo only. Never reads environment files or an existing database.
set -eu
token=${LOCAL_PRICING_RUN_ID:-$(node -e 'console.log(require("crypto").randomBytes(16).toString("hex"))')}
case "$token" in *[!0-9a-f]*|'') echo 'Invalid run ID' >&2; exit 1;; esac
[ "${#token}" -eq 32 ] || { echo 'Invalid run ID' >&2; exit 1; }
name="kips-pricing-$token"
server_pid=''
server_start=''
start_time() { [ -r "/proc/$1/stat" ] && awk '{print $22}' "/proc/$1/stat" 2>/dev/null || :; }
signal_owned() {
  pid=$1; sig=$2; current=$(start_time "$pid")
  [ -n "$server_start" ] && [ "$current" = "$server_start" ] && kill "-$sig" "$pid" 2>/dev/null || {
    [ -d "/proc/$pid" ] || return 0
    [ -n "$current" ] || echo "Cannot verify process $pid ownership; skipping signal" >&2
    [ -n "$current" ] && [ "$current" != "$server_start" ] && echo "Process $pid changed; skipping signal" >&2
    :
  }
}
cleanup() {
  trap - EXIT HUP INT TERM
  if [ -n "$server_pid" ]; then
    signal_owned "$server_pid" TERM
    count=0
    while kill -0 "$server_pid" 2>/dev/null && [ "$count" -lt 5 ]; do sleep 1; count=$((count + 1)); done
    signal_owned "$server_pid" KILL
    wait "$server_pid" 2>/dev/null || :
  fi
  owner=$(timeout -k 2s 5s docker inspect --format '{{index .Config.Labels "kips.pricing.run"}}' "$name" 2>/dev/null) || owner=''
  if [ "$owner" = "$token" ]; then
    timeout -k 2s 10s docker rm -fv "$name" >/dev/null 2>&1 || echo 'Disposable container cleanup failed' >&2
  fi
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
timeout -k 2s 30s docker run -d --name "$name" --label "kips.pricing.run=$token" -e POSTGRES_PASSWORD=local-test -e POSTGRES_DB=kips_test -p 127.0.0.1::5432 postgres:16-alpine >/dev/null
tries=0
until timeout -k 2s 5s docker exec "$name" pg_isready -U postgres -d kips_test >/dev/null 2>&1; do
  tries=$((tries + 1)); [ "$tries" -lt 30 ] || { echo 'Postgres did not start' >&2; exit 1; }
  sleep 1
done
node --import tsx tests/scripts/local-pricing.ts "$name" &
server_pid=$!
server_start=$(start_time "$server_pid")
wait "$server_pid"
server_pid=''
