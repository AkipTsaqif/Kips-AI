#!/bin/sh
set -eu
export LOCAL_PRICING_PASSWORD="$(node -e 'process.stdout.write(require("crypto").randomBytes(24).toString("base64url"))')"
export LOCAL_PRICING_RUN_ID="$(node -e 'process.stdout.write(require("crypto").randomBytes(16).toString("hex"))')"
name="kips-pricing-$LOCAL_PRICING_RUN_ID"
log=$(mktemp)
sh tests/scripts/local-pricing.sh >"$log" 2>&1 &
pid=$!
cleanup() {
  trap - EXIT HUP INT TERM
  kill -TERM "$pid" 2>/dev/null || :
  count=0
  # Inner cleanup gets time to stop the server and remove its container.
  while kill -0 "$pid" 2>/dev/null && [ "$count" -lt 65 ]; do sleep 1; count=$((count + 1)); done
  kill -KILL "$pid" 2>/dev/null || :
  wait "$pid" 2>/dev/null || :
  owner=$(timeout -k 2s 5s docker inspect --format '{{index .Config.Labels "kips.pricing.run"}}' "$name" 2>/dev/null) || owner=''
  if [ "$owner" = "$LOCAL_PRICING_RUN_ID" ]; then
    timeout -k 2s 10s docker rm -f "$name" >/dev/null 2>&1 || echo 'Disposable container fallback cleanup failed' >&2
  fi
  rm -f "$log"
}
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
tries=0
until grep -q '^Local pricing ready at ' "$log"; do
  if ! kill -0 "$pid" 2>/dev/null; then echo 'Disposable pricing runner failed to start' >&2; exit 1; fi
  tries=$((tries + 1)); [ "$tries" -lt 60 ] || { echo 'Disposable pricing runner did not start' >&2; exit 1; }
  sleep 1
done
timeout -k 5s 45s npx playwright test --config tests/browser/playwright.config.ts
