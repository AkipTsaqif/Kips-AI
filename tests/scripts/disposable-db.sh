#!/bin/sh
set -eu
suite="$1"
case "$suite" in identity|contract|billing|gateway|e2e) ;; *) echo 'Unknown suite' >&2; exit 1;; esac
name="kips-test-$(node -e 'console.log(require("crypto").randomBytes(8).toString("hex"))')"
cleanup() { docker rm -f "$name" >/dev/null 2>&1 || :; }
trap cleanup EXIT HUP INT TERM
docker run -d --name "$name" -e POSTGRES_PASSWORD=local-test -e POSTGRES_DB=kips_test -p 127.0.0.1::5432 postgres:16-alpine >/dev/null
tries=0
until docker exec "$name" pg_isready -U postgres -d kips_test >/dev/null 2>&1; do
  tries=$((tries + 1)); [ "$tries" -lt 60 ] || { echo 'Postgres did not start' >&2; exit 1; }
  sleep 1
done
port=$(docker port "$name" 5432 | sed 's/.*://')
case "$suite" in identity) testfile=identity ;; contract) testfile=openai ;; billing) testfile=store ;; gateway) testfile=integration ;; e2e) testfile=customer-flow ;; esac
TEST_DATABASE_URL="postgres://postgres:local-test@127.0.0.1:$port/kips_test" npx tsx --test "tests/$suite/$testfile.test.ts"
