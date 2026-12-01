#!/bin/sh
set -eu
token="$(node -e 'console.log(require("crypto").randomBytes(16).toString("hex"))')"
name="kips-payments-$token"
cleanup() { docker rm -f "$name" >/dev/null 2>&1 || :; }
trap cleanup EXIT HUP INT TERM
docker run -d --name "$name" --label "kips.payments.test=$token" -e "POSTGRES_PASSWORD=$token" -e "POSTGRES_DB=payments_$token" -p 127.0.0.1::5432 postgres:16-alpine >/dev/null
tries=0
until docker exec "$name" pg_isready -U postgres -d "payments_$token" >/dev/null 2>&1; do
  tries=$((tries + 1)); [ "$tries" -lt 60 ] || exit 1
  sleep 1
done
port=$(docker port "$name" 5432 | sed 's/.*://')
PAYMENTS_TEST_CONTAINER="$name" PAYMENTS_TEST_TOKEN="$token" TEST_DATABASE_URL="postgres://postgres:$token@127.0.0.1:$port/payments_$token" npx tsx --test tests/payments/prerequisite.test.ts tests/payments/payments.test.ts tests/payments/reconciliation.test.ts
