# Per-tier token balances

Status: **implemented (2026-12-03)**.

## What was built

- H1 `2d58d86`: migration 011, tier balances and reservation/ledger tiers, billing store,
  bootstrap v11 and migration lists (planned changes 1, 2 and 8).
- H2 `0f2d73e`: all-tier model routing, duplicate-model refusal and Owner models cards
  (planned changes 3 and 7).
- H3 `3e9a340`: tier rates, quotes, orders, funding and balance API; tier-specific overflow
  checks and Owner rate endpoints (planned changes 4, 5 and 6).
- H4 `4be9465`: tier balances, top-up picker, usage and pricing UI and portal tests
  (planned changes 7 and 8).

For compatibility, `availableCredits`, `tokensRate` and legacy top-level top-up rate fields
still represent Regular. `customer_balance` remains in sync for Regular only. A later migration
must drop `customer_balance` and remove the legacy fields after clients switch.

### Test mapping

- Regular-only debit, insufficient Premium, reservation release/settlement and tier immutability:
  `tests/billing/tier-balances.test.ts`; gateway routing and duplicate models:
  `tests/gateway/upstream-tiers.test.ts`.
- Premium top-up, rate, quote/order tier and per-tier overflow:
  `tests/payments/payments.test.ts`, `tests/payments/manual.test.ts` and
  `tests/payments/topup-rate.test.ts`.
- Migration without loss and bootstrap: `tests/billing/tier-balances.test.ts`.
- Portal: `tests/portal/customer.spec.ts`, `tests/portal/owner-models.spec.ts`,
  `tests/portal/owner-pricing.spec.ts` and `tests/portal/api.test.ts`.

The plan below is retained as historical context.

## User decisions

- Three tiers: `regular`, `premium`, `unrestricted`. Each has its own OmniRoute API key
  (Owner models page, table `upstream_tier`, migration 010).
- **Each customer has a separate token balance per tier.** A call to a Regular model deducts
  only Regular tokens; Premium tokens are never touched.
- **Each tier has its own top-up rate** (Rp per 1M tokens). Today `payment_topup_rate` is one
  global rate.
- **Any customer can buy and use any tier.** No owner assignment. Top up gets a tier picker;
  the balance shows Regular / Premium / Unrestricted separately.
- **Keep the per-model multiplier** inside a tier (default 1.0).
- **Model names never span tiers.** The owner keeps OmniRoute keys disjoint. Still enforce it:
  a model listed by two connected tiers is refused (404 / not offered) and flagged on Owner models.

## Planned changes

1. **Migration 011** (`011_tier_balances.sql`):
   - `customer_tier_balance(user_id, tier, credits >= 0, PK(user_id, tier))`. Migrate the
     existing `customer_balance.credits` into `tier = 'regular'`. Insert trigger creates
     three zero rows per user (replace or extend `initialize_customer_balance`).
     Keep `customer_balance` until every reader is switched, then drop it in a later migration.
   - `tier` column (`NOT NULL DEFAULT 'regular'`, CHECK in the three values) on
     `billing_reservation`, `billing_ledger`, `payment_quote`, `payment_order`, and
     `payment_topup_rate`.
   - Recreate `payment_order_transition()` with `tier` added to the frozen-column tuple
     (latest version is in 009) and `billing_reservation_transition()` likewise (002).
2. **Billing store** (`apps/api/src/billing/store.ts`): `reserve/settle/release` take a tier.
   Lock and update `customer_tier_balance WHERE user_id AND tier`. Store the tier on the
   reservation; settle/release use the reservation's tier, not the caller's.
3. **Gateway** (`apps/api/src/app.ts`): `modelRoute()` returns a per-model map
   `model -> { tier, adapter, bounds }` built from every connected tier (only the Regular tier
   is wired today; extend `resolve` to all three). `/v1/models` and `/api/account` list the
   union. The fixture model counts as `regular`. `/api/account` should also return each model's tier.
4. **Payments** (`apps/api/src/payments/routes.ts`, `manual.ts`): `/api/payments/options`
   returns per-tier rates. Quote takes `tier`, uses that tier's latest rate, and stores it on
   the quote. Order copies the tier from the quote. Approval/confirmation credits
   `customer_tier_balance` for the order's tier. Overflow checks (`available + holds + credits
   > MAX_UNITS`) must sum holds **for that tier only**. The ledger funding row records the tier.
5. **Owner endpoints**: `/api/owner/topup-rate` GET returns per-tier current + history; POST
   takes `{ tier, idrPerMillionTokens }`.
6. **`/api/balance`** returns `{ balances: { regular, premium, unrestricted } }`. Keep
   `availableCredits` (= regular) during the transition so existing tests keep passing, then
   remove it.
7. **Portal**: BalanceStat shows three balances (Overview, Top up). Top up has a tier picker.
   Usage table gets a Tier column. Owner pricing rate card becomes per tier and shows each
   model's tier. Owner models shows a warning for models listed by more than one tier.
8. **Bootstrap/tests**: `scripts/local/portal.ts` prepare() v10 → v11; the version asserts in
   `tests/payments/{topup-rate,merchant-qris}.test.ts` change to 11; add 011 to every migration
   list (`tests/helpers/setup.ts`, `tests/payments/prerequisite.ts`,
   `tests/e2e/portal-flow.test.ts`, `tests/scripts/local-pricing.ts`). Portal specs that assert
   `Available credits: N` / `availableCredits` need updates (grep `tests/portal`, `tests/e2e`).

## Tests to add

- Regular call deducts Regular only; Premium balance unchanged. Premium call with zero Premium
  tokens → 402 even with Regular tokens.
- Top up Premium credits only Premium; uses Premium's rate; quote/order keep their tier.
- Overflow check per tier. Reservation tier is immutable; settle/release restore the right tier.
- Duplicate model across two connected tiers is refused and flagged.
- Migration 011 moves existing single balances into Regular, with no loss.

## Verification

`npx tsc --noEmit`, `npm run build`, `npm run test:portal:client`, portal browser suite, and
DB suites via `sh tests/scripts/native-db.sh <files>` on this Windows machine (no Docker), or
the Docker suites on the Linux workstation.
