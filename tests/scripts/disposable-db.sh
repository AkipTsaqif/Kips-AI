#!/bin/sh
set -eu
suite="$1"
case "$suite" in
  identity) testpath=identity/identity ;;
  contract) testpath=contract/openai ;;
  billing) testpath=billing/store ;;
  tier-balances) testpath=billing/tier-balances ;;
  gateway) testpath=gateway/integration ;;
  upstream-tiers) testpath=gateway/upstream-tiers ;;
  playground) testpath=gateway/playground ;;
  production-gateway) testpath=billing/production-gateway ;;
  e2e) testpath=e2e/customer-flow ;;
  portal-flow) testpath=e2e/portal-flow ;;
  merchant-qris) testpath=payments/merchant-qris ;;
  topup-rate) testpath=payments/topup-rate ;;
  migrate) testpath=server/migrate ;;
  sumopod) testpath=payments/sumopod ;;
  sumopod-webhook) testpath=payments/sumopod-webhook ;;
  manual) testpath=payments/manual ;;
  manual-flow) testpath=e2e/manual-payments ;;
  reconciliation) testpath=payments/reconciliation ;;
  *) echo 'Unknown suite' >&2; exit 1 ;;
esac
name="kips-test-$(node -e 'console.log(require("crypto").randomBytes(8).toString("hex"))')"
id=''
cleanup() { if [ -n "$id" ]; then docker rm -fv "$id" >/dev/null; fi; }
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
id=$(docker run -d --name "$name" -e POSTGRES_PASSWORD=local-test -e POSTGRES_DB=kips_test -p 127.0.0.1::5432 postgres:16-alpine)
tries=0
until docker exec "$id" pg_isready -U postgres -d kips_test >/dev/null 2>&1; do
  tries=$((tries + 1)); [ "$tries" -lt 60 ] || { echo 'Postgres did not start' >&2; exit 1; }
  sleep 1
done
port=$(docker port "$id" 5432 | sed 's/.*://')
TEST_DATABASE_URL="postgres://postgres:local-test@127.0.0.1:$port/kips_test" npx tsx --test "tests/$testpath.test.ts"
