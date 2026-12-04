# SumoPod payment gateway — plan and spec (2026-12-04)

Status: approved by the owner on 2026-12-04. Branch `development`. Base `16c5975`.

## Owner decisions

- Provider: SumoPod (`https://api-pay-sandbox.sumopod.com` sandbox; production base URL from config).
  Payment method QRIS (`payment_method_type_code: "QRIS"`).
- **Fee is paid by the customer, with leeway** so the owner never loses money. Kips computes a
  surcharge *before* creating the payment (SumoPod returns the real fee only after create):
  `surcharge = ceil_to_100( base × (feePct + leewayPct) / 100 + feeFixed )`.
  Defaults: `feePct = 1.3`, `leewayPct = 0.5`, `feeFixed = 0`. Customer pays `base + surcharge`.
  **Tokens are computed from `base` only** (unchanged quote logic). Store base, surcharge,
  payable, the SumoPod `fee` and `net_amount`. If the real `fee > surcharge`, raise an owner alert
  (`payment_fee_shortfall`) — never change the customer's credits.
- Manual QRIS + WhatsApp flow stays as a **fallback** selected by config
  (`KIPS_PAYMENT_PROVIDER=sumopod|manual`, default `manual` when no SumoPod key is set).
- Webhook verification: **Svix signature** with the official `svix` package (exact pin `2.11.2`),
  `new Webhook(secret).verify(rawBody, headers)` on the **raw, unparsed body** (Fastify: register a
  raw-body content-type parser scoped to the webhook route only). Library enforces the 5-minute
  timestamp tolerance. Additionally store every processed `svix-id` (unique) so a replay is a no-op.
  The `X-Webhook-Token` alternative is NOT used.
- Expiry: Kips order and SumoPod link both **1 hour** (`expires_in_hours: 1`). The quote/rate is
  locked for that hour. A completed webhook after expiry, or with a wrong amount, goes to the
  existing reconciliation path (never credits automatically).

## SumoPod API (from provider docs)

Create: `POST {base}/api/v1/payments`, headers `Content-Type: application/json`,
`X-Api-Key: <key>`. Body: `order_id`, `amount` (integer IDR), `currency: "IDR"`,
`expires_in_hours` (1–24, optional), `success_return_url`, `cancel_return_url` (optional),
`payment_method_type_code` (optional, `"QRIS"`).
Response: `payment_id` (uuid), `order_id`, `amount`, `fee`, `net_amount`, `payment_link_url`,
`status` (`pending`), `expires_at` (ISO).

Webhook: POST to the URL configured in SumoPod Settings, must answer 2xx within 10 s (can be resent
from their Webhooks tab). Events: `payment.completed`, `payment.failed`, `payment.expired`,
`payment.test`. Payload `{ event_type, data: { payment_id, order_id, amount, fee, net_amount,
status, payment_method, paid_at, settled_at, completed_at } }`. `paid_at` = customer paid;
`settled_at`/`completed_at` = T+2 settlement estimate (informational).
Headers: `svix-id`, `svix-timestamp`, `svix-signature` (may hold several space-separated `v1,<sig>`
values during secret rotation; the library handles this). Secret format `whsec_...`.

## Contract shared by all tasks (defined in J1, consumed by J2/J3)

- Migration `db/migrations/019_sumopod.sql`:
  - `payment_order` gets nullable columns: `base_amount_idr bigint`, `surcharge_idr bigint`,
    `provider_payment_id text UNIQUE`, `provider_link_url text`, `provider_fee_idr bigint`,
    `provider_net_idr bigint`, `provider_status text`, `paid_at timestamptz`. Add them to the
    frozen-column rules where appropriate (base/surcharge/provider_payment_id/link immutable once
    set; provider_fee/net/status/paid_at may be set by the webhook). Read the latest
    `payment_order_transition()` before changing it.
  - `payment_webhook_event(svix_id text PRIMARY KEY, provider text, event_type text,
    order_id text, received_at timestamptz default clock_timestamp())`, append-only.
  - Add to every migration list + production `migrate.ts` + local bootstrap (v18 → v19) with
    already-present detection and a regression test.
- Config (`apps/api/src/config.ts`, `deploy/.env.example`, docs): `KIPS_PAYMENT_PROVIDER`,
  `KIPS_SUMOPOD_BASE_URL` (default sandbox), `KIPS_SUMOPOD_API_KEY`, `KIPS_SUMOPOD_WEBHOOK_SECRET`,
  `KIPS_SUMOPOD_FEE_PCT` (1.3), `KIPS_SUMOPOD_FEE_FIXED_IDR` (0), `KIPS_SUMOPOD_LEEWAY_PCT` (0.5),
  `KIPS_SUMOPOD_TIMEOUT_MS` (10000). Secrets are never logged (pino redaction) and never returned.
  Fee maths in integers (basis points), never floats in the final amount.
- Gateway (`apps/api/src/payments/sumopod.ts`): implements `PaymentGateway` (`provider: 'sumopod'`).
  - Pure `sumopodSurcharge(baseIdr, { feeBps, fixedIdr, leewayBps })` exported and unit tested.
  - `createPayment` with `AbortSignal.timeout`, strict response validation (zod or manual), maps
    errors to a sanitized `payments_unavailable` (503) without leaking provider text.
  - `instructions()` returns JSON `{ kind: 'link', url, paymentId, expiresAt }` (string) or the
    routes accept a structured result — choose the least invasive change and document it in
    `plans/sumopod-gateway.md` "Implementation notes" for J2/J3.
  - SumoPod create must NOT run while holding long DB locks if avoidable; if it must run inside the
    order transaction (current pattern), keep the 10 s timeout and document why.
  - Idempotency: `order_id` = Kips order id; retries of the same order reuse the stored link.
- Customer order JSON adds: `provider`, `baseAmountIdr`, `surchargeIdr`, `paymentUrl` (sumopod only).
  `/api/payments/options` adds `provider` and the fee settings needed to show
  "Rp X + fee Rp Y = Rp Z" before ordering (or a `surchargeIdr` on the quote — J1 decides and
  documents).

## Tasks

| ID | Goal | Depends on |
|---|---|---|
| J1 | Contract: migration 019, config, `sumopod.ts` create + surcharge, routes/quote changes, fake SumoPod test server `tests/helpers/fake-sumopod.ts` | — |
| J2 | Webhook `POST /api/payments/sumopod/webhook`: svix verify on raw body, `svix-id` dedupe, completed → credit order tier exactly once (reuse the confirmation crediting code path; refactor into a shared function rather than duplicating), failed/expired → update order, mismatch/late → reconciliation, fee shortfall alert, `payment.test` → 200. 401 for bad signature, 400 malformed, 200 for unknown order (logged, reconciliation) so SumoPod does not retry forever. DB tests. | J1 |
| J3 | Portal: TopUp shows base + fee + total, Pay opens the SumoPod link (same tab), `/top-up?order=<id>` return handling polls order status; manual flow unchanged when provider=manual. Owner payments shows provider, surcharge, real fee, net, shortfall badge. Mocked browser tests (Chromium + Firefox). | J1 |
| J4 | Docs (`docs/payments-sumopod.md`, PRODUCTION-CHECKLIST, `.env.example`) + `npm run test:sumopod:sandbox` (opt-in, reads `KIPS_SUMOPOD_SANDBOX_API_KEY` from env, creates a real sandbox payment, prints the link; never commits or logs the key) | J2, J3 |

J2 and J3 run in parallel in separate git worktrees after J1 is committed.

## Rules

- AGENTS.md: bounded runs (`timeout`), task-owned processes only, disposable DBs, Linux uses
  `tests/scripts/disposable-db.sh` (add new suites to its case list; use `docker rm -fv`).
- Never read `.env` files. The real API key / webhook secret must never appear in code, tests,
  commits, logs or docs. Tests use generated fake secrets (`whsec_` + random base64).
- Money in integers / BigInt. Credits only from verified webhooks.
- Do not commit; the parent commits after review.

## Implementation notes

`instructions()` returns a JSON string containing `{kind, url, paymentId, expiresAt, fee, netAmount, status}`. The quote has `surchargeIdr`; options expose `provider` and `feeSettings` (basis points and fixed IDR). Orders expose `provider`, `baseAmountIdr`, `surchargeIdr`, and `paymentUrl`; `amountIdr` is payable. Credits remain based on the quote base. SumoPod orders persist the validated provider expiry; manual orders retain their existing expiry.

Creation runs within the quote-locking transaction to prevent duplicate links on concurrent retries; the configured timeout (at most 10 seconds) bounds the provider wait, not unrelated database waits. Provider failures roll back the order. The current order transition only permits pending-to-paid; J2 must extend it for failed/expired webhook state changes.

## Contract additions (2026-12-04, before J2/J3)

- **Currency:** SumoPod webhook payloads carry no `currency`. Kips creates only IDR SumoPod orders,
  so the webhook does not require a currency field. A completed event is accepted only when
  `data.payment_id` AND `data.order_id` match the same `payment_order` row with provider `sumopod`,
  and `data.amount` equals that row's payable `amount_idr`. If SumoPod ever sends `currency`, it
  must be `IDR`, otherwise reconciliation.
- **Owner list for SumoPod orders** (manual owner routes are not registered when provider is
  sumopod). J2 implements, J3 consumes:
  `GET /api/owner/payments/provider-orders?cursor=<opaque>` — owner only, same origin rules as the
  manual owner list (`readOrigin`), newest first, page size 50. Response:
  `{ orders: Array<{ id, reference, userId, tier, provider: 'sumopod', status:
  'pending'|'paid'|'failed'|'expired', amountIdr, baseAmountIdr, surchargeIdr, credits,
  providerPaymentId, providerStatus: string|null, providerFeeIdr: number|null,
  providerNetIdr: number|null, feeShortfall: boolean, paidAt: string|null, createdAt, expiresAt }>,
  nextCursor: string|null }`. `feeShortfall` = providerFeeIdr > surchargeIdr.
  J3 adds `api.ownerProviderOrders(cursor?)` + type to apps/web/src/api.ts.

## Pause status (2026-12-04, end of day, work-laptop)

`development` has J1 (`fe3dbd1`) and the contract additions (`30558b1`). J2 and J3 were built in
parallel worktrees and are pushed as WIP branches, **not merged**:

| Task | Branch (pushed) | Head | Review state |
|---|---|---|---|
| J2 webhook + owner provider-order list + migrations 020/021 | `wip/sumopod-j2-webhook` | `8bc39eb` (11 commits on `30558b1`, incl. `wip:` commits) | Code structure approved by review round 1; round-2 test gaps were added in `8bc39eb` (webhook suite 15 tests / 14 subtests, sumopod 4, payments 25, reconciliation 3, migrate 1 — worker-reported). **Needs a final reviewer pass.** |
| J3 portal (fee breakdown, https redirect, return polling, continue payment, owner SumoPod table) | `wip/sumopod-j3-portal` | `c206194` (3 commits on `30558b1`) | **Approved** (round 2). Parent verified typecheck, Chromium 105/105, Firefox 15/15. |

### Resume steps

1. `git fetch origin` and check out `development`.
2. Final reviewer pass on `wip/sumopod-j2-webhook` (diff `30558b1..8bc39eb`; round-1 review findings
   1–6 must all be covered). Fix if needed.
3. Land on `development`: squash J2 into one commit
   (`feat(payments): verify SumoPod webhooks and credit paid orders`), then cherry-pick J3's 3 commits
   (or squash to one `feat(portal): ...`). J2 must land before or together with J3: J3's owner page
   calls `GET /api/owner/payments/provider-orders`, which J2 adds.
4. Run the full Linux/Docker suite on `development` (typecheck, build, all `disposable-db.sh` suites
   incl. `sumopod`, `sumopod-webhook`, `migrate`, portal Chromium + Firefox, dev smoke, browser
   pricing, UI review screenshots). Then save the vault changelog entries and write the payment flow
   note (`kips-ai-payment-flow`).
5. J4: docs (`docs/payments-sumopod.md`, PRODUCTION-CHECKLIST, `.env.example`) and the opt-in
   `npm run test:sumopod:sandbox` (reads the sandbox key from env only).
6. Delete the WIP branches after landing; remove the Pi worktrees under
   `../worktrees/kips-ai/` only with the owner's OK (four are old P4–P6 checkpoints from 1 Dec).

### Owner to-dos

- Rotate the SumoPod sandbox API key: it was pasted into an agent chat on 2026-12-04.
- Check the real SumoPod QRIS fee in the dashboard; defaults are 1.3% + 0.5% leeway
  (`KIPS_SUMOPOD_FEE_PCT`, `KIPS_SUMOPOD_LEEWAY_PCT`).
- Configure the webhook URL in SumoPod Settings after deploy:
  `https://<domain>/api/payments/sumopod/webhook`; copy the `whsec_...` signing secret into
  `KIPS_SUMOPOD_WEBHOOK_SECRET`.
