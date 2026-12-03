# Model overhead verification

Date: 2026-12-03. Base revision: 094b1c7 plus the changes committed with this report.

## Scope and result

Implemented owner estimate controls and customer disclosure; billing continues to charge all provider-reported input and output tokens. Values are estimates, not proof of hidden instructions or a fixed surcharge. Reset deletes both values until another owner test. Zero can also mean unmeasured.

Checks completed in this run (each command exited 0):

- `timeout 300 npm run typecheck`
- `timeout 300 npm run build` (warnings: bundle size and dependency `use client` directives)
- `KIPS_TEST_FILE_TIMEOUT=120 timeout 600 sh tests/scripts/native-db.sh tests/gateway/overhead.test.ts tests/gateway/chat-gateway.test.ts tests/gateway/readiness.test.ts` — 4 + 9 + 3 passed.
- `timeout 900 npx playwright test --config tests/portal/playwright.config.ts tests/portal/overhead.spec.ts` — 2 passed.
- `timeout 900 npx playwright test --config tests/portal/playwright.config.ts` — 92 passed.
- `KIPS_TEST_FILE_TIMEOUT=120 timeout 600 sh tests/scripts/native-db.sh tests/gateway/overhead.test.ts tests/conformance/sdk.test.ts tests/server/migrate.test.ts` — 4 + 9 + 1 passed after adding DELETE and numeric-bound checks.
- `timeout 300 node --import tsx --test --test-force-exit tests/portal/api.test.ts tests/portal/format.test.ts tests/portal/hooks.test.ts` — 20 passed.
- `git diff --check` — passed.

Contiguous logs for the last three suites are local, untracked files under `.pi/verification/overhead-{browser,db,client}.log`.

## Coverage

`tests/gateway/overhead.test.ts`: fake loopback upstream; separate basic/stream estimates; manual values survive retesting; reset and remeasure; owner/origin enforcement for writes; integer bounds; account/models metadata; chat holds equal base estimate plus exactly one mode-specific overhead; charges still equal reported usage times the multiplier.

`tests/portal/overhead.spec.ts`: owner display, prefixed model IDs, integer validation, save payload, reset, customer disclosure and model switching to unknown/zero values. Full suite also covers existing session-boundary hooks.

## Review and limits

- No dependencies or real credentials added. Test credentials are synthetic and used only on loopback.
- Overhead editor now uses the existing guarded action and checks mounted/current session before applying asynchronous results.
- Customer text and docs distinguish estimated extra usage from a confirmed cause; they explain unknown zero and embeddings exclusion.
- Review agents failed at startup because their provider quota was exhausted. Local review was performed; no independent reviewer verdict is claimed.
- Live OmniRoute was not called in this run. The earlier user-supplied conformance report passed chat, both stream modes, tools and owner tests; embeddings was skipped.
- Dedicated exact hold assertions cover chat. Messages/Responses retain the existing conformance coverage, not a new nonzero-overhead matrix.
- Manual owner acceptance and deployment/restore rehearsal remain separate gates; this report is not production certification.
