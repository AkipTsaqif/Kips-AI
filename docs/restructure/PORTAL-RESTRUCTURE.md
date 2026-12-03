# Kips AI portal UI/UX restructure (2026-12-02)

**Status: Restructure implemented on branch restructure/portal-ui (not merged, not deployed).**
Branch `restructure/portal-ui` was cut from `integration/local-portal` at `1357f34`
("fix(portal): show workspace navigation only after sign-in"). Nothing is deployed or merged.
The user approved a **full restructure**, not a bug-only pass.

---

## Implementation status (2026-12-02)

The sections below this update record the original handoff and its historical state. Their
proposals, open decisions, and verification notes do not describe the current status.

### Round I (2026-12-03) — per-tier balances

The user chose separate Regular, Premium and Unrestricted balances and top-up rates.
Any customer can buy any tier. Calls debit only the model's tier; model multipliers stay.
Duplicate model names across connected tiers are refused and flagged. New balances start at zero.

Commits: H1 database and billing `2d58d86`; H2 gateway and Owner models `0f2d73e`;
H3 payments and balance API `3e9a340`; H4 portal `4be9465`. Compatibility fields and
migration follow-up are recorded in [TIER-BALANCES.md](TIER-BALANCES.md).

Verification ran sequentially. Counts are passed tests; composite commands show suite counts.

| Command | Result |
| --- | --- |
| `npx tsc --noEmit` | passed, 0 errors |
| `npm run build` | passed |
| `npm run test:portal:client` | 20 passed |
| `npm run test:portal:browser` | 79 passed |
| `npm run test:portal:firefox` | 2 passed |
| `npm run test:dev:smoke` | 1 passed |
| `npm run test:dev:firefox` | 1 passed |
| `npm run test:portal:integrated` | 1 passed |
| `npm run test:browser:pricing` | 1 passed |
| `npm run test:identity` | 5 passed |
| `npm run test:contract` | 10 passed |
| `npm run test:billing` | 3 + 1 passed |
| `npm run test:tier-balances` | 7 passed |
| `npm run test:gateway` | 6 + 9 + 4 passed |
| `npm run test:payments` | 11 + 3 + 3 + 7 + 1 passed |
| `npm run test:topup-rate` | 2 passed |
| `npm run test:merchant-qris` | 2 passed |
| `npm run test:manual` | 3 + 7 + 1 passed |
| `npm run test:reconciliation` | 3 passed |
| `npm run test:customer-flow` | 1 passed |

`test:payments` is fully green; `b003df9` fixed the old failure. The UI review screenshot
suite also passed 4 tests. The build reports bundle size and module directive warnings.

### Round H (2026-12-02): manual payments without receipt references

The user found that typing a receipt reference was painful for customers, and that the owner
could not match the reference anyway. The user wants manual QRIS + WhatsApp confirmation now and
a payment gateway next. The user chose: a unique-amount code, a WhatsApp button, and one-click
approval with an optional merchant transaction ID.

- Migration `009_manual_unique_amount`: `payment_order.unique_code_idr`; `amount_idr` is the
  payable amount (base + code). Receipt-reference columns become nullable. The merchant ref is
  optional on approval and stays unique when given. New append-only `payment_contact` table.
  Local bootstrap upgrades v8 to v9.
- The server allocates a code of Rp 1–999 under an advisory lock. The code is unique among
  open manual orders: claimed, or created in the last 3 days. The QR carries the payable amount.
- API: `POST /api/payments/orders/:id/claim` (no body), `GET /api/payments/contact`,
  `GET`/`POST /api/owner/payment-contact`, `GET /api/owner/payments/orders`, and
  `POST /api/owner/payments/orders/:id/approve` with `{amountIdr, transactionRef?}`. The old
  `/api/owner/payments/claims*` routes are removed.
- UI: Top up shows **Pay exactly Rp X**, the order code `KP-XXXXXXXX`, **I've paid** and
  **Confirm via WhatsApp**. Owner payments shows **Open top-ups** with **Approve Rp X** buttons
  and a **Payment confirmations** card for the WhatsApp number.
- Docs: `docs/manual-shopeepay.md` and `docs/test-locally.md` are rewritten. The selector table
  below is outdated for the payment screens; the current specs are
  `tests/portal/manual-shopeepay.spec.ts` and `tests/portal/owner-payments.spec.ts`.

### Round G (2026-12-02)

The user reported that the Model dropdown still did not open in real Firefox and that bank
apps refused the QRIS. Headless tests did not reproduce the native select issue, so G1
replaced it with a shadcn Radix Select. Chromium and Firefox tests cover mouse and keyboard
use. The select closes during a session check. Real Firefox still needs user confirmation.

The QRIS generator produces valid EMV data, but local scripts used a synthetic merchant
template. Banks cannot accept that demo QR. G2 adds migration `008_merchant_qris` and owner
`GET` and `POST /api/owner/merchant-qris` endpoints. New orders read the template through the
transaction client; existing orders keep their payload. Local bootstrap upgrades v7 to v8.
Owner payments has a **Payment QR code** card for pasted text or an image decoded in the
browser with `jsqr` 1.4.0. It warns when the demo QR is in use. `test:merchant-qris` covers
the merchant QRIS changes.

Commits:

- `6cc4f6f` fix(portal): use shadcn Radix select for the owner model picker
- `5ab4773` feat(payments): let the owner set the real ShopeePay static QRIS

#### How to use your real QRIS

1. Sign in as owner and open **Owner payments** → **Payment QR code**.
2. Paste the QRIS text or upload a photo or screenshot of your ShopeePay static merchant QR.
   Never paste a dynamic QR that already contains an amount.
3. Select **Save QR code**. As a customer, create a small top-up, such as Rp 1,000, and scan
   it with a bank app.

Local scripts start in demo mode on every fresh disposable database. `npm run local:pricing`
removes its database on exit, so set the QRIS again on each run. `npm run local` with a
persistent database keeps it.

#### Round G verification

| Check | Result |
|---|---|
| `npx tsc --noEmit` | Pass |
| `npm run build` | Pass (bundle and directive warnings) |
| `test:portal:client` | 20/20 |
| `test:portal:browser` | 69/69 |
| `test:portal:firefox` | 1/1 |
| `test:dev:smoke` | 1/1 |
| `test:dev:firefox` | 1/1 |
| `test:portal:integrated` | 1/1 |
| `test:browser:pricing` | 1/1 |
| `test:identity` | 5/5 |
| `test:topup-rate` | 2/2 |
| `test:merchant-qris` | 2/2 |
| `test:manual` | 5/5 across three suites |
| `test:reconciliation` | 3/3 |
| `test:customer-flow` | 1/1 |
| `test:contract` | 10/10 |
| `test:billing` | 4/4 across two suites |
| `test:gateway` | 15/15 across two suites |
| `test:payments` | 6/7; known pre-existing missing `billing_reservation.outcome` column failure |
| Screenshot harness | 4/4 |

### Follow-up round (2026-12-02)

The user reported that owner payments stayed on loading in dev mode and that the Model select
in Firefox did nothing. The user also wanted to set credits per top-up.

At multiplier 1.0, one credit equals one token. Per-model multipliers remain. A missing model
price still refuses calls. The owner sets an audited, versioned top-up rate in Rp per 1,000,000
tokens. New quotes use the latest rate; existing quotes keep their rate. The result rounds down
to whole tokens. If no rate exists, the server uses its configured `creditsPerIdr` default.
The UI says tokens; API field names remain unchanged.

- The claims pager handles StrictMode effect replay; `test:dev:smoke` checks owner pages.
- Focus revalidation waits until the user has been away for at least one second
  (`AWAY_THRESHOLD_MS`). The model selector uses the kit Select. `test:portal:firefox` and
  `test:dev:firefox` cover it. Headless tests did **not** reproduce the Firefox root cause;
  the user must confirm the fix in real Firefox.
- Migration `007_topup_rate` and owner endpoints add the rate. Local bootstrap upgrades
  persistent databases from v6 to v7; `test:topup-rate` covers the upgrade and rates.
- Owner pricing has the rate UI. Customer-facing balances and usage say tokens.
- Local and dev runner scripts verify PID start time before process cleanup.

Follow-up commits:

- `0937ef7` fix(portal): keep owner claims loading StrictMode-safe and add dev-mode smoke test
- `25f5c24` fix(portal): skip focus revalidation for brief blurs and add kit select with Firefox tests
- `42c826f` feat(payments): add owner-set top-up rate in Rp per million tokens
- `e542daf` feat(portal): add owner top-up rate UI and show balances in tokens

On Linux, run `npm ci && npm run build && npm run local:pricing` with Docker. Set the rate
under Owner pricing. `npm run local` requires the `postgresql-16` server package for `initdb`
and `pg_ctl`; the client package alone is not enough.

### Decisions

- Use the shadcn toolchain: `class-variance-authority` (cva), `clsx`, `tailwind-merge`,
  `radix-ui`, and `tw-animate-css`.
- Format IDR as `Rp 50,000`. Keep a separate Overview at `/`.
- Use one-step `Pay Rp X`. The server still supplies a quote first.

### Implementation commits

| Commit | Purpose |
|---|---|
| `add442a` | Add shadcn kit, formatters and shared route list. |
| `52f3f6c` | Add account and pricing API with guarded session hooks. |
| `539a03f` | Rebuild workspace shell with owner-aware navigation and mobile sheet. |
| `dc2bb8f` | Rebuild auth screen with visible links and verification-only resend. |
| `04e955d` | Move API keys to a dedicated page with table and revoke confirmation. |
| `5a559bf` | Move call history to a usage page with a compact responsive table. |
| `7fb0f1f` | Add one-step top-up with Rp formatting and ShopeePay steps. |
| `3f02fcc` | Add overview and dark-mode feedback colours. |
| `43dcceb` | Rebuild owner pages and revalidate softly on 401. |

### Recovery map

| Path | Purpose |
|---|---|
| `apps/web/src/ui/`, `hooks/`, `lib/` | Shared components, guarded hooks and utilities. |
| `apps/web/src/pages/` | Auth, Overview, Top up, Keys, Usage and owner pages. |
| `apps/web/src/Workspace.tsx` | Workspace shell and navigation; no separate shell directory. |
| `apps/web/src/routes.ts`, `format.ts`, `globals.css` | Shared routes, formatting and global styles. |
| `apps/web/src/styles.css`, `legacy.css`, `CustomerPortal.tsx` | Deleted legacy files. |
| `docs/restructure/baseline/` | Before screenshots. |
| `docs/restructure/after/` | Desktop and mobile after screenshots. |

### Session and test contracts

A private API 401 now starts soft session revalidation instead of immediately discarding the
workspace. Private content stays mounted but hidden and inert while the session is checked.
This preserves drafts when the same session is still valid and prevents stale private content
from showing. A changed or expired session still invalidates it. The server uses 401 for a
missing or unverified session and 403 for a forbidden owner or origin request. A 403 does not
trigger session revalidation.

Tests navigate to the route for each page. Presets use `Rp` names; the payment button says
`Pay Rp X` or `Choose an amount`. Orders expose `data-order-id` and an `sr-only` summary.
Usage rows use `call-<id>` and `data-cell`; keys use `key-<id>`; payments use `payment-<id>`.
Pricing uses table rows. Owner-only navigation tests mock `/api/account`. Customer ShopeePay
copy explains the steps and that a submitted reference is not settlement.

### Verification results

These results are from the follow-up verification. The screenshot harness also passed 4/4.

| Check | Result |
|---|---|
| Typecheck | ✓ |
| Build | ✓ |
| `test:portal:client` | 19/19 |
| `test:portal:browser` | 62/62 |
| `test:portal:firefox` | 1/1 |
| `test:dev:smoke` | 1/1 |
| `test:dev:firefox` | 1/1 |
| `test:portal:integrated` | 1/1 |
| `test:browser:pricing` | 1/1 |
| `test:identity` | 5/5 |
| `test:topup-rate` | 2/2 |
| `test:contract` | ✓ |
| `test:billing` | ✓ |
| `test:gateway` | ✓ |
| `test:customer-flow` | ✓ |
| `test:reconciliation` | 3/3 |
| `test:manual` | ✓ |
| `test:payments` | FAIL 6/7; pre-existing on baseline `5e2ae17`. |

The `tests/payments/payments.test.ts` test “overflow protects held funds…” fails with
`column "outcome" of relation "billing_reservation" does not exist`. Migration
`db/migrations/003_gateway.sql` adds that column; the payments DB setup apparently does not
apply it. This failure predates the restructure and remains open.

### Open items and environment

- Fix the pre-existing payments test setup separately. Copy-icon and minor polish are optional.
- This workstation runs Linux and has Docker. Section 8's historical Windows-only PostgreSQL
  notes are not required here. Run `npm ci` after checkout.

---

## 1. What happened

1. The user asked for a review of the portal because its UI/UX was very poor.
2. The portal was built (`npm run build`). A Playwright screenshot harness was run against the
   built bundle with synthetic mocked API data on an OS-assigned loopback port (no real server,
   no database, no payments). Captures: auth, customer, customer with an open QR order,
   owner payments, owner pricing, and customer in dark mode, at 1440×900 and 390×844.
   The baseline images are in `docs/restructure/baseline/`.
3. A review was delivered (section 3). The user chose "full restructure".
4. Prep work done before the pause:
   - A read-only subagent made an inventory of every UI contract that the browser tests depend
     on (section 6).
   - The backend was given `GET /api/account`, so that the UI can decide whether to show owner
     navigation (section 2).
   - The screenshot harness moved to `tests/ui-review/` so that later runs can produce
     before/after comparisons.

## 2. Changes in this commit

| File | Change |
|---|---|
| `apps/api/src/app.ts` | New `GET /api/account` with `requireReadOrigin` and `requireVerifiedSession`. Returns `{ id, email, isOwner, models }`. `isOwner` is true only when `ownerAccountId` is set and equals the session user. `models` is the list of enabled model IDs (fixture: `['fixture-enabled']`; OmniRoute: the configured model). **This endpoint only controls navigation.** Owner routes still enforce `requireOwner` on the server. |
| `tests/identity/identity.test.ts` | Asserts: 401 without a session; the owner gets `isOwner: true` and `models: ['fixture-enabled']`; a non-owner gets `isOwner: false`; a foreign `Origin` gets 403. **Not run yet** (needs a disposable PostgreSQL database; see section 8). |
| `tests/ui-review/shots.spec.ts`, `tests/ui-review/playwright.config.ts` | Screenshot harness. It uses `tests/portal/fixture.ts`, so the built bundle is served on port 0 and closed through its retained handle. Output folder: `UI_REVIEW_OUT` (default `docs/restructure/baseline`). The suite's `testMatch` does not include it, so it is not part of the portal suite. |
| `docs/restructure/baseline/*.png` | Twelve baseline screenshots of the old UI. |
| `DESIGN.md` | The user's "Jakarta" design language, the source of truth for the redesign. It was untracked; it is committed now so that the branch is self-contained. |

Verified: `npx tsc --noEmit` passes. `npm run build` passes. The harness passes 4/4 when
`UI_REVIEW_OUT` points to a scratch folder.

## 3. Review findings (the reasons for the restructure)

### 3.1 Functional bugs

1. **Invisible sign-in links.** "Create account" and "Forgot password" have computed colour
   `rgb(250,250,250)` on a `rgb(255,255,255)` card. The cause is that the `.auth-card nav button`
   rule makes the background transparent but keeps the primary-button foreground colour.
   (`apps/web/src/styles.css` ~L1245–1247.)
2. **Owner navigation shows for every customer.** In `Workspace.tsx` the `navigation` array is
   static. The client has no owner flag. Non-owners click the links and get an error screen.
   The server does block them correctly (401/403).
3. **Owner pricing leftovers.** A stray `—` follows each version
   (`{price.model}: {price.multiplier} —` in `OwnerPricing.tsx`). The model is hard-coded
   (`const MODEL = 'fixture-enabled'`), so with OmniRoute the save fails with "Unsupported model".
   An empty `role=status` paragraph leaves a gap. The page uses raw `fetch` instead of `api.ts`
   and does not go through the session boundary.
4. **The raw route path shows in the top bar** (`.workspace__route-path`).
5. **Dark mode inverts primary buttons to solid white.** `DESIGN.md` §1.5 says that dark mode
   darkens and does not invert.

### 3.2 UX problems

- **Every button is the same black primary slab.** Sign in, Google, "Resend verification
  email", the amount presets, Open payment, Revoke, Load more and Refresh all look alike. There
  is no hierarchy, and destructive actions (Revoke) look like primary actions.
- **Lists are written as dotted sentences.** Payment history and keys render as
  `date · id · status · amount · credits [button]`, and the button wraps. Status is plain text,
  not a badge. Long IDs dominate.
- **Call history uses about 230 px per call** (a six-row `dl` per record). It should be a table.
- **Number formatting is inconsistent:** `50,000 IDR` next to `50000 credits`, and the balance
  shows as `123456`.
- **The top-up flow has too many steps:** preset → Get quote → Create payment. The QR sits
  inside an amber warning box that contains a second warning. The customer-facing text uses
  owner/settlement language ("payer-submitted reference, not evidence that settlement has been
  verified").
- **Headers and account actions differ per page.** Sign out and Link Google sit in a misaligned
  header card on the customer page. The owner pages repeat Sign out in another style.
- **Chrome noise.** The brand appears four times. There are UPPERCASE overlines on every card
  (WALLET, ACCESS, USAGE LEDGER, PUBLISH CONFIGURATION …).
- **Sizing errors.** The amount input is about 100 px next to large preset buttons. The pricing
  Save button is about 600 px wide. The theme toggle is a heavy dark pill.
- **Mobile has two "open navigation" controls:** the top-bar menu button and the bottom-sheet
  toggle.

### 3.3 Root causes in the code

- **Two styling systems are mixed.** The customer page and the shell use a hand-written
  `styles.css` (1,258 lines, with leftover selectors such as `.shell:has(> h1 + h2)` for an
  older login, "predates the hook"). The owner pages use inline Tailwind utility strings. There
  are no shared components.
- **`CustomerPortal.tsx` is unmaintainable.** Components are written on one line, with async
  handlers inline in the JSX. Each change is risky, which is why the page was patched and never
  redesigned.

## 4. Target design

Source of truth: root `DESIGN.md` ("Jakarta"). For a page-based CRUD app (§5 "Projects without
a workspace"): neutral shadcn base for pages; deep-navy panel for navigation; PT Sans everywhere;
PT Sans Narrow for IDs and codes in badges; compact density; Lucide icons; colour only for data
and status; dark mode darkens and does not invert.

### 4.1 Information architecture (proposed routes)

| Route | Page | Contents |
|---|---|---|
| `/` | Overview | Balance (formatted), quick actions (Top up, Create key, Docs/base URL), last 5 calls, pending payment banner if one exists |
| `/top-up` | Top up | Amount presets plus custom amount, then an inline quote, then QR card with countdown and amount, then receipt reference. Payment history table below |
| `/keys` | API keys | Create key; one-time secret card with copy button; keys table (ID, created, status badge, Revoke as a destructive ghost button with confirmation) |
| `/usage` | Usage | Calls table: time, model, status badge, input, output, multiplier, debit, request ID (copyable). Load more |
| `/owner/payments` | Owner payments | **Owner only in navigation.** Claims queue as cards or table with the verification form |
| `/owner/pricing` | Owner pricing | **Owner only.** Model selector from `/api/account.models`; current price; append-only history table |
| `/reset` | Password reset | Unchanged behaviour |

Account menu (email, Link Google, Sign out) and the theme toggle go in the sidebar footer
(desktop) or the top bar (mobile). No page-level Sign out buttons.

**The route list is duplicated in four places, and all must be updated:**
`apps/web/src/main.tsx` (`routes` set and render switch), `scripts/local/portal.ts` (~L71
HTML routes), `tests/portal/fixture.ts` (~L19), and `tests/e2e/portal-flow.test.ts` (~L303).
Consider exporting one `PORTAL_ROUTES` constant.

### 4.2 Component kit (new `apps/web/src/ui/`)

Button (`primary | secondary | ghost | destructive | link`, sizes `sm | md`), Badge/StatusBadge
(pending=amber, claimed=blue, paid/completed=green, expired/revoked=neutral,
failed/interrupted=red; always text plus colour), Card, PageHeader (title + description +
actions), DataTable (table on ≥768 px, stacked rows on mobile, no horizontal overflow), Field /
Input / Label, Notice (info | warning | error), EmptyState, Spinner, CopyButton, Countdown,
Money / Credits formatters.

**Open decision:** add the shadcn toolchain (`class-variance-authority`, `clsx`,
`tailwind-merge`, Radix primitives) or write small local primitives. Only Tailwind 4,
`lucide-react` and `qrcode.react` are installed now.

### 4.3 Styling

Replace `styles.css` with a short `globals.css`: `@import 'tailwindcss'`, the dark variant
(`&:where(.dark, .dark *)` — keep the explicit class so the theme toggle works), `@theme` tokens
from DESIGN.md §2/§9 (`--color-panel`, `--color-panel-selected`, the neutral shadcn set,
fonts), the base border override, and the skip link. Delete all page-specific CSS. Keep the
inline theme bootstrap script in `index.html` (it prevents a flash).

### 4.4 Formatting rules

- IDR: one format everywhere, for example `Rp 50,000` (or keep `50,000 IDR`; **decide once**).
  Note that preset button names are test contracts (`10,000 IDR`, `10 IDR`); see section 6.
- Credits are **fixed-point strings with up to 6 decimals** (`formatUnits` in
  `apps/api/src/billing/fixed.ts`) and can exceed `Number.MAX_SAFE_INTEGER`. **Do not convert
  them with `Number()`.** Group the integer part of the string and keep the fraction.
- Dates: compact relative and absolute (`Dec 2, 07:33`), with the full timestamp in `title`.
- IDs: truncate in the middle, monospace or narrow font, with a copy button.

## 5. Behaviour that must be preserved (cross-cutting invariants)

These are why the code uses `sequence` refs, `busy` refs and `boundary.isCurrent()`
everywhere. A rewrite into hooks must keep every one:

- **Session boundary.** Each private resource belongs to the current account/session
  generation (`usePortalSession().boundary`, `api.ts` `sessionGeneration`). Late responses from
  an old account must never update keys, balance, payments, the selected order or its QR, usage,
  or owner claims. `<Workspace key={user.id}>` remounts on account change.
- **Expiry.** A null, malformed or past `expiresAt` means unauthenticated. A valid session
  expires on a timer without needing focus.
- **Revalidation.** focus, visibilitychange, the `portal:session-change` storage event and the
  `portal:unauthorized` event trigger a check. While a same-account soft check is pending,
  private content is `inert`, `aria-busy`, and `visibility:hidden`, **but stays mounted**, so
  drafts survive and balance is not re-read.
- **Guest.** While checking, show `role=status` containing `Checking session`. A signed-out
  user gets no `.app-sidebar`, no `.mobile-menu-button` and no owner links. Email and password
  values survive revalidation (the sign-in form stays mounted).
- **SPA navigation.** One document. Use `pushState`/`popstate` and `aria-current="page"` on the
  active link. OAuth keeps the full redirect.
- **Single-flight actions.** Create key, Revoke, Create payment, claim and approve must not send
  duplicate writes. The control is disabled while pending and can be retried after a failure.
- **Latest response wins.** Quote, order, refresh and pagination are sequence-checked. A newer
  amount, selection or account invalidates older responses.
- **Opaque cursors** (`+/= &?`) are passed through unchanged. Pagination controls disappear on
  account change.
- **QR only** for a pending order with a payload and an unexpired browser-clock expiry. A
  customer receipt reference never credits the balance; only owner approval does.
- **Secrets.** A new key secret appears once and goes away on dismiss or account switch.
  Revoked keys show `Revoked` and no Revoke button.
- **Owner approval form** starts blank. It sends `{ transactionRef, amountIdr }` and removes
  the claim after success.
- **Unknown usage values** show `Unavailable`, never `0`.
- **No horizontal overflow** at a width of 375 px.

## 6. Test contracts that the redesign will break (update them deliberately)

Suites: `tests/portal/*.spec.ts` (mocked, `npm run test:portal:browser`),
`tests/browser/pricing.spec.ts` (real backend through `local-pricing`, Docker),
`tests/e2e/portal-flow.test.ts` (real backend, browser to ledger).

| Contract used today | Where | Notes for the rewrite |
|---|---|---|
| Heading `Your workspace` | workspace.spec | Becomes the Overview heading; update the test |
| `section` filtered by heading `Balance and top-up`, `API keys`, `Call history` | e2e `section()` helper | Pages move to separate routes; tests must navigate (client-side link click) before using the section |
| Text `/^Available credits: N$/` (one text node) | e2e, customer.spec | Keep one accessible text node, for example `<p>Available credits: <span>…</span></p>`, or change the regex. Formatting `10` → `10` is fine; grouping changes large values |
| `/^Payment ([^:]+): pending/` — **e2e reads the order ID from this text** | e2e, customer.spec (`Payment pending-1:`, `Payment synthetic-order: pending`, `Payment old:`/`new:`) | Replace with a stable `data-order-id` plus a status badge, and update all tests; or keep a visually hidden summary line |
| `li.record` and `dd` nth(0..5) for call fields | e2e, customer.spec | The table rewrite breaks these. Use `data-testid="call-<requestId>"` and cell labels, and update the tests |
| `ul li code` for the key ID; `[role=status]` with `New key (shown once)` and `code` | e2e, key-actions | Keep the secret status region and `code`; the key ID cell can stay `code` |
| Button names: `Create key`, `Revoke`, `Dismiss key`, `Get quote`, `Create payment`, `Refresh payment`, `Open payment`, `Load more calls`, `Load more payments`, `Submit receipt reference`, `Approve verified payment`, `Sign out`, `Sign in`, `Create account`, `Reset password`, `Save`, `Dark` (exact), presets `10,000 IDR` / `10 IDR` | many | If you fold "Get quote" + "Create payment" into one step, update the five customer specs and e2e |
| Labels: `Email`, `Password`, `Name`, `Amount (IDR)`, `Multiplier`, `ShopeePay receipt transaction reference`, `Merchant transaction reference for <id>`, `Verified merchant amount for <id>` | many | Keep the labels; they are good accessible names |
| `data-testid="claim-<orderId>"`, heading `Manual ShopeePay claims` | owner-payments, e2e | Keep |
| Heading `ShopeePay manual review`; text `not evidence that settlement has been verified`, `remains pending`, `/^Receipt reference submitted/`; owner text `not evidence of settlement` | manual-shopeepay, e2e, owner-payments | Customer wording should be simpler; update the tests together with the copy. Keep the meaning: a claim is not settlement |
| **Pricing: list item text `fixture-enabled: 7.125 —` (the test depends on the stray-dash bug)**, status `Price saved.`, `A verified owner session is required.`, `Could not save price. Check the multiplier and owner session.` | browser/pricing.spec | Fixing the dash breaks this test. Update it in the same change |
| Link `Owner pricing` / `Owner payments`; `aria-current=page` | workspace.spec, customer.spec | **Owner links become owner-only.** These specs mock only `get-session`; they must also mock `/api/account` → `{ isOwner: true }`. Specs that return 404 for unknown paths will get `isOwner: false`, which is correct |
| `.app-sidebar`, `.mobile-menu-button` absent for guests | workspace.spec | Keep these class names or change the test |
| `svg[role="img"]` = QR | many | qrcode.react renders this with `title`; make sure no other `svg[role=img]` exists (Lucide icons must stay `aria-hidden`) |
| `document.documentElement.scrollWidth <= innerWidth` at 375 px | customer.spec | The tables must not overflow |

**New behaviour needs a fallback:** if `/api/account` fails, treat the user as a non-owner and
do **not** block the customer UI. Sequence-guard it with the session boundary.

## 7. Execution plan (resume here)

1. Settle the open decisions (section 9).
2. Build `apps/web/src/ui/` primitives and the new `globals.css`. Delete `styles.css`.
3. Rebuild the shell: `Workspace.tsx` with owner-aware navigation from `/api/account`, an
   account menu, one mobile navigation control, no raw path, and a lighter theme toggle.
   Centralise `PORTAL_ROUTES`.
4. Split `CustomerPortal.tsx` into `pages/Overview.tsx`, `pages/TopUp.tsx`, `pages/Keys.tsx`,
   `pages/Usage.tsx` and `pages/Auth.tsx`. Move the sequencing into hooks (for example
   `useGuardedAction`, `useLatest`, `usePaged`) that take `boundary`. Keep every invariant in
   section 5.
5. Rebuild the owner pages on the same kit. Move pricing to `api.ts`, the boundary, and a model
   selector.
6. Fix the auth screen: visible secondary links, Google as a secondary button, and "Resend
   verification" as a link shown only after a sign-in fails with "not verified".
7. Update the tests from section 6 deliberately, and add tests for owner-only navigation, the
   `/api/account` fallback and the new routes.
8. Run the full verification (section 8). Capture after-screenshots with
   `UI_REVIEW_OUT=docs/restructure/after` and compare them with the baseline.

The split into pages (step 4) matters most and is the most likely to break tests. Do it before
any visual polish.

## 8. Verification commands

- `npx tsc --noEmit`
- `npm run build`
- `npm run test:portal:client`
- `npm run test:portal:browser` (mocked Chromium; needs Playwright Chromium installed)
- Identity, including the new `/api/account` assertions, and the real browser-to-ledger
  `tests/e2e/portal-flow.test.ts`: there is no Docker on this workstation. Use a run-owned
  disposable PostgreSQL 16 cluster (`C:/Program Files/PostgreSQL/16/bin`, `initdb` into
  `mktemp -d`, random password, free loopback port, one fresh database per suite, stop only via
  `pg_ctl -D <owned dir>`). See the project skill `verify-kips-local-postgres`.
- Screenshots: `npm run build && UI_REVIEW_OUT=docs/restructure/after npx playwright test --config tests/ui-review/playwright.config.ts`

## 9. Open decisions for the user

1. Add the shadcn toolchain (cva / clsx / tailwind-merge / Radix), or use hand-written
   primitives.
2. IDR display format: `Rp 50,000` or `50,000 IDR`.
3. Keep a separate Overview page, or make `/` go straight to Top up.
4. Combine quote and order into one "Pay Rp X" step (the server still quotes first), or keep
   two explicit steps.

## 10. Safety rules (from AGENTS.md and past incidents)

Never stop processes by name, command-line pattern or port (a past `taskkill /IM node.exe`
killed Pi). Use port 0 and retained handles. Use fresh disposable databases and stop only a
cluster this run created. Do not pay the synthetic demo QR. Selecting ShopeePay does not
authorise live payments.
