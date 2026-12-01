# Kips AI: prepaid customer portal

## Context and workspace
This directory is the project root. Keep all source, tests, docs and deployment definitions here. No nested repository. Develop and test locally without contacting the VPS. Only prepare a live integration check near deployment, with owner approval. The local plan is authoritative.

## Approach
Customers sign up, buy prepaid credits with QRIS, and call a branded OpenAI-compatible API. Fastify controls access, balances and limits before forwarding to OmniRoute. One TypeScript app container serves the API and the built React + Vite + Tailwind CSS portal. A separate PostgreSQL container stores accounts, prices, orders, calls and the credit ledger.

## Reuse
No existing local source was found. Reuse OmniRoute as the private upstream rather than building a model router. Use a local simulated upstream with deterministic streaming and usage fixtures for development; these tests do not establish production compatibility.

## Steps and files to modify
All paths are relative to this directory. Each task includes its acceptance check. Start implementation only after plan approval. Confirm a clean `development` branch first; if the repo or branch does not exist, ask before creating it.

- [ ] **P1 — Local workspace and model contract.** `package.json`, `apps/api/`, `apps/web/`, `tests/contract/`. Set up TypeScript, Fastify, React, Vite and Tailwind. Test `GET /v1/models` and `POST /v1/chat/completions` with an OpenAI-compatible client against a local fixture, both streaming and non-streaming. Only list enabled models.
- [ ] **P2 — Identity and keys.** `apps/api/src/auth/`, `apps/api/src/keys/`, `db/migrations/`. Support Google and verified email/password sign-in, password reset, explicit account linking, and revocable API keys. Accounts start at zero. Customers can access their portal without credits; revoked keys cannot make calls.
- [ ] **P3 — Ledger and owner pricing.** `apps/api/src/billing/`, `apps/api/src/pricing/`, `apps/web/src/pages/OwnerPricing.tsx`, `db/migrations/`. Reserve credits atomically using a conservative input bound and enforced output cap. Reject unsupported request shapes. Snapshot the model multiplier on admission. Charge completed calls once: `(input tokens + output tokens) × multiplier`, using fixed-point credits. Price edits are audited, owner-only and not retroactive. Concurrent requests cannot spend the same credits.
- [ ] **P4 — Gateway and call records.** `apps/api/src/gateway/`, `apps/api/src/history/`, `tests/gateway/`. Return 402 `insufficient_balance` and local 429 with retry guidance without contacting OmniRoute. Enforce per-account rate and concurrency limits across keys. For disconnects before completion, cancel upstream, mark interrupted and release the hold; **zero customer charge**. Failures and missing trustworthy final usage do not debit customers. Recover abandoned holds after a restart. Limit repeated interruptions even though they are free.
- [ ] **P5 — QRIS top-ups.** `apps/api/src/payments/`, `tests/payments/`. Quote preset or custom IDR amounts at the same rate. Show credits before payment. Only credit after verifying provider confirmation, order, amount and currency. Repeated confirmations must produce one credit entry. Use local fixtures until a gateway is chosen; require sandbox verification before live payments.
- [ ] **P6 — Customer portal.** `apps/web/src/pages/`, `apps/web/src/styles.css`, `apps/web/vite.config.ts`. Deliver balance/top-up, API keys and history screens. For each call show time, request ID, requested model name, outcome, input and output tokens, multiplier and actual debit. Show unknown counts as unavailable, not zero. Link charges to the ledger. Paginate records; do not log prompts, responses or raw keys. Test mobile layouts and account isolation.
- [ ] **P7 — Deployment readiness.** `Dockerfile`, `compose.yaml`, `docs/operations.md`, `tests/e2e/`. Build and test Compose locally, including database backup/restore. Near deployment only, request approval for VPS checks: model-specific usage bounds, stream cancellation, peak resource use, disk space, HTTPS and private upstream access. Disable unverified models. Deployment is a separate approval.

- [ ] **P8 — Documentation and vault handoff.** Document local setup, customer flows, billing rules, operations, verified behavior and outstanding launch gates. Save the canonical guide in `docs/`, publish a secret-free copy to the owner's vault and read it back to verify the handoff.

## Verification and launch gates
Run the local end-to-end flow: sign up → mock verified QRIS payment → create key → complete a call → reconcile history and balance. Repeat with a duplicate payment, simultaneous calls, rejected requests, interrupted streams and a restart during a hold. Verify two customers cannot see each other's keys, payments or calls. Check production assets include Tailwind styles.

Before going live: owner selects models and multipliers, IDR conversion rate, top-up bounds, account limits, payment gateway and email sender; configures OAuth; and verifies resale rights. No subscriptions, auto-recharge, teams, chat UI, Responses API, Anthropic Messages API or general admin dashboard in v1.
