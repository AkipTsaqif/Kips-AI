# Production-ready Kips gateway — plan

## Implementation status

The historical plan below describes the earlier baseline, not current status.

- **API/gateway:** production server, migrations and readiness fence; chat, embeddings, Messages and Responses routes; metering, per-key caps and allowlists, request statistics, model health and owner alerts.
- **Web:** owner model/pricing/payment/alert controls; customer playground, keys, activity, request log and API documentation.
- **Deployment:** Compose, Nginx, environment template and backup/restore-test scripts.
- **S4 results:** conformance 9 pass, 1 real-upstream skip; soak 3 pass. These are reported results, not a fresh run.
- **Known gaps:** automated real-upstream conformance is not implemented; its environment variables do not activate the skipped test. Responses background requests are not explicitly rejected or safely supported as metered asynchronous work. Responses retrieval routes based on the latest reservation for the originating key rather than storing the response's model. Live payment, SMTP, OAuth, deployment, backups and actual upstream behavior still require owner verification.


Status: **ready for review**. Base: `restructure/portal-ui` @ `f6fc952` (2026-12-03). Vault slug `kips-ai`.
Execution: by **parallel subagents** (owner request) in git worktrees, coordinated by the main agent (see "Execution").

## Context
An owner model test passing today does not mean customers can use the model. Gaps (refs at `f6fc952`):
- Unpriced model → 503; owner test ignores price. Hold = (tier input bound + output bound) × multiplier (`apps/api/src/billing/store.ts:67-68`) → a customer needs ≥20,000 × mult tokens to send "hi".
- Request schema is strict (`apps/api/src/app.ts:358-368`): only `model`, string `messages`, `stream`, `stream_options` → `temperature`, `max_tokens`, `tools`, images, `response_format` all get 400.
- Adapter re-serializes chunks and drops unknown deltas (`apps/api/src/gateway/omniroute.ts:150-185`) → tool calls/reasoning lost; only `stop`/`length` finish reasons accepted (`:120-122`); one 30 s total timeout incl. streams (`:68,203`); usage above bounds → no charge but upstream cost (`app.ts:439-441`).
- DB CHECKs forbid charge > hold and usage > bound (`db/migrations/002_billing.sql:21-24`), balances can't go negative (`011_tier_balances.sql`).
- No production entrypoint (`apps/api/src/server.ts` throws on purpose); local launchers only (`scripts/local/portal.ts` requires loopback + local DB); SMTP/Google exist but are unwired (`apps/api/src/auth/mail.ts`, `auth/auth.ts`).
- `app.ts` is a 549-line monolith → parallel workers would collide.
Goal: next owner test = production-ready on the VPS next to OmniRoute.

## Decisions (owner, 2026-12-03)
| Topic | Decision |
|---|---|
| Scope | Gateway robustness · production server + deploy · real SMTP + Google login · ops/monitoring · OpenRouter-like customer stats |
| Endpoints | `/v1/chat/completions` (full), `/v1/embeddings`, Anthropic `/v1/messages`, OpenAI `/v1/responses` |
| Request features | Sampling params, tools/function calling, vision/file parts, JSON/structured output, reasoning, other common OmniRoute/OpenRouter fields |
| Pricing | **Keep one multiplier per model**: charge = (input + output tokens) × multiplier (cached/reasoning tokens counted inside as reported) |
| Hold | (estimated prompt tokens + requested output) × multiplier, capped by tier bounds; no `max_tokens` → **output hold default 1,024**, owner-configurable per tier |
| Usage above hold | **Charge full real cost; tier balance may go negative**; negative tier blocks new calls in that tier until topped up |
| Runtime failure | Fail fast, no charge; model auto-flagged **Degraded** after 5 consecutive upstream failures; owner decides |
| Health | Passive (real traffic) + manual owner tests; no scheduled spend |
| Attribution | Send hashed customer id to OmniRoute (`user`, `X-OmniRoute-Session-Id: kips:<hash>`) |
| Content | **Never store prompts/replies** (metadata only) |
| Customer stats | Activity dashboard (1d/7d/30d/**lifetime**; by model, key, tier, day), request log with filters + CSV, named keys with per-key **token cap per tier per period** + model allowlist, `GET /api/v1/generation?id=` |
| Responses API state | Kips tracks which customer owns each response id; forwards `previous_response_id` / GET / DELETE only for owned ids |
| Deploy | Same VPS as OmniRoute; **nginx** terminates HTTPS; Kips joins OmniRoute's Docker network (`http://omniroute:20128/v1`); domain not bought yet → placeholder `KIPS_PUBLIC_URL` |
| Email / alerts | Any SMTP via env; alerts in owner dashboard + **Telegram bot** |
| Branching | **Merge `restructure/portal-ui` into `development` first** (fast check: `origin/development` has 1 extra docs commit, `git merge-tree` reports no conflicts), then branch `feat/production-gateway` from `development` |

## Upstream facts used (research 2026-12-03)
- OmniRoute v3.8.55 `ChatCompletionRequest` documents `model, messages, stream, temperature, max_tokens, top_p, n, stop, frequency_penalty, presence_penalty, seed, logprobs, top_logprobs, response_format, tools, tool_choice, parallel_tool_calls, service_tier, user`; also accepts `max_completion_tokens`, `reasoning`/`reasoning_effort`, image/file parts; unknown fields may be dropped or rejected upstream (not a transparent tunnel).
- Finish reasons: `stop, length, tool_calls, content_filter, function_call` (+ rare nonstandard). Mid-stream errors arrive in-band as `data: {"error":...}`; heartbeats are empty `chat.completion.chunk` with `choices: []` every 15 s.
- Usage: present on success; can be **estimated** (`estimated` flag) when provider gives none; stream usage needs `stream_options.include_usage=true`; extra fields `prompt_tokens_details.cached_tokens`, `completion_tokens_details.reasoning_tokens`. Cost headers: `X-OmniRoute-Response-Cost`, `-Tokens-In/-Out`, `-Provider`, `-Latency-Ms`, `-Request-Id`.
- `/v1/models` runtime rows may include `context_length`, `max_output_tokens`, `capabilities`, `type`, modalities, `pricing` (USD/1M).
- OmniRoute default timeouts: fetch 600 s, stream idle 600 s, stream lifetime 1,260 s. Health: `GET /api/health`.
- OpenRouter parity targets: same param list (+ `top_k, min_p, repetition_penalty, reasoning, provider/models` extensions we do **not** forward), error envelope `{ error: { code, message, metadata } }` with 400/401/402/403/408/429/502/503, `X-Generation-Id` header, generation lookup fields (latency, generation_time, tokens, cost, finish_reason, streamed, cancelled), activity metrics (spend, requests, tokens, by model/key/day, CSV export).

## Approach
### A. Foundation (sequential, before parallel work)
1. **Split `apps/api/src/app.ts`** into Fastify plugins without behavior change: `routes/auth.ts`, `routes/account.ts`, `routes/owner/{upstreams,model-tests,pricing,topup,merchant}.ts`, `routes/history.ts`, `routes/keys.ts`, `routes/v1/{models,chat}.ts`, `routes/playground.ts`; shared `context.ts` (session helpers, `requireOwner`, `requireOrigin`, `modelRoute`, billing, limiter, fence). All existing tests must still pass unchanged.
2. **Shared contracts** in `apps/api/src/gateway/contracts.ts`: `MeteredCall` (account, key id, tier, model, endpoint, source, hold estimate, bounds), `UsageReport` (prompt, completion, cached, reasoning, estimated flag, upstream cost/provider/request id), `GatewayError` (OpenRouter-style envelope + HTTP code + retry-after), `RequestStats` (latency, TTFT, generation ms, streamed, cancelled, finish reason, native finish reason).
3. **Migration 013 `production_gateway.sql`** (single migration owned by the foundation so packages don't fight over numbering):
   - `customer_tier_balance.credits` CHECK `>= 0` → allow negative (charges only; payments/holds still validated in code).
   - `billing_reservation`: drop `charge <= hold_amount` and `input/output <= bound` CHECKs; keep `charge = (in+out) × multiplier`; add `api_key_id`, `endpoint` (`chat|embeddings|messages|responses`), `hold_input`, `hold_output`, `cached_tokens`, `reasoning_tokens`, `usage_estimated`, `streamed`, `cancelled`, `finish_reason`, `native_finish_reason`, `error_code`, `latency_ms`, `ttft_ms`, `upstream_request_id`, `upstream_provider`, `upstream_cost_usd` (numeric), `overage` (charge − hold when > 0). Update frozen-column trigger.
   - `api_key`: `name`, `last_used_at`, `allowed_models jsonb NULL`; new `api_key_limit(key_id, tier, tokens, period daily|weekly|monthly|lifetime)`.
   - `upstream_tier`: `default_output_hold`, `timeout_first_token_ms`, `timeout_idle_ms`, `timeout_total_ms`, `trusted_private_http` (Docker network host allowed without UI consent).
   - `model_health(model, tier, consecutive_failures, last_error, last_failure_at, last_success_at, degraded_since)`; `owner_alert(id, kind, payload jsonb, created_at, acknowledged_at, telegram_sent_at)`; `responses_owner(response_id, user_id, created_at)`.
   - Bootstrap v12 → v13 in `scripts/local/portal.ts`; add 013 to every migration list (same places as 012).
4. **Billing store v2** (`apps/api/src/billing/store.ts`): `reserve(MeteredCall)` with request-sized hold, refuse when tier balance ≤ 0 or < hold (402 `insufficient_balance`); `settle(UsageReport, RequestStats)` charges full `(in+out) × mult` (may exceed hold → balance negative, record `overage`), writes stats columns; `release(stats)` records failure stats; per-key period caps checked in `reserve` (402 `key_limit_exceeded` with metadata). Keep fence/generation semantics.

### B. Parallel work packages (after foundation merges)
Each package owns the listed files only; shared files are touched only through the foundation contracts. One worktree branch per package.

| Pkg | Scope | Owns |
|---|---|---|
| **P1 Chat gateway** | Full `/v1/chat/completions`: permissive validated schema (all OmniRoute-documented fields + `max_completion_tokens`, `reasoning`, `reasoning_effort`, content parts `text/image_url/file/input_audio`, tool/developer roles; `n` must be 1); strip Kips-irrelevant extensions (`provider`, `models`, `route`, `plugins`, `transforms`) with clear 400; force `stream_options.include_usage=true` upstream; pass-through SSE that forwards every delta verbatim (tool_calls, reasoning, refusal), drops heartbeats, converts in-band upstream errors to OpenAI error chunk + `finish_reason:"error"`; accept all finish reasons; usage parsing incl. cached/reasoning/estimated + OmniRoute cost headers; attribution headers; `X-Generation-Id` response header; timeouts: connect, first-token (default 120 s), idle (90 s), total (900 s), per-tier override; error mapping to OpenRouter-style envelope | `apps/api/src/gateway/omniroute.ts` (rewrite as `upstream-client.ts` + `sse.ts`), `routes/v1/chat.ts`, `gateway/schema/chat.ts`, `tests/gateway/chat-*.test.ts`, `tests/contract/openai*.test.ts` |
| **P2 Hold sizing** | `gateway/estimate.ts`: conservative prompt-token estimator (UTF-8 bytes/3 for text, +image/file allowance per part from tier config, +tool schema bytes, ×1.2 margin), output hold = min(requested max, tier output bound) or tier `default_output_hold`; pre-flight refuse when estimate > tier input bound (400 `context_length_exceeded`); unit tests with tokenizer comparison fixtures | `gateway/estimate.ts`, `tests/gateway/estimate.test.ts` |
| **P3 Embeddings + Messages + Responses** | `/v1/embeddings` (bill input tokens × mult, hold from estimate), Anthropic `/v1/messages` (+ `count_tokens` passthrough, Anthropic SSE metering from `message_start`/`message_delta` usage), `/v1/responses` (+ GET/DELETE by id with `responses_owner` checks; stream metering from `response.completed` usage); all through billing store v2 | `routes/v1/{embeddings,messages,responses}.ts`, `gateway/anthropic-sse.ts`, `gateway/responses-sse.ts`, tests |
| **P4 Model readiness + health** | Owner models: per model "Ready for customers" checklist (connected, not duplicate, priced, last non-stream test OK, last **stream** test OK, not Degraded) + capability badges from upstream `/v1/models` (context, max output, vision, tools); owner test runs non-stream + stream (+ tool-call probe if model advertises tools); passive health: `model_health` updated on each real call; Degraded after 5 consecutive upstream failures → owner alert; tier settings UI for timeouts, default output hold, trusted private HTTP | `routes/owner/model-tests.ts`, `gateway/health.ts`, `apps/web/src/pages/OwnerModels.tsx`, tests |
| **P5 Customer stats** | APIs: `/api/stats/activity?range=1d|7d|30d|lifetime&group=model|key|tier|day` (requests, tokens in/out/cached/reasoning, charged tokens per tier, errors, avg latency/TTFT, tokens/s), `/api/stats/requests` (filters: date, model, key, tier, status, endpoint, source; cursor) + CSV export, `/api/v1/generation?id=` (API-key auth, own requests only, OpenRouter field names); UI: new **Activity** page (charts with a small dependency-free SVG chart component), Usage → request log with filters/detail drawer/CSV | `routes/stats.ts`, `routes/v1/generation.ts`, `apps/web/src/pages/{Activity,Usage}.tsx`, `apps/web/src/ui/chart.tsx`, tests |
| **P6 API keys v2** | Name/rename keys, last used, per-key model allowlist, per-key token caps per tier per period (daily/weekly/monthly/lifetime) with usage bars; enforcement hook in billing reserve (from foundation) | `routes/keys.ts`, `apps/api/src/keys/keys.ts`, `apps/web/src/pages/Keys.tsx`, tests |
| **P7 Production server + deploy** | `apps/api/src/server.ts` real entrypoint: env config (`KIPS_PUBLIC_URL`, `DATABASE_URL`, `KIPS_AUTH_SECRET`, `KIPS_UPSTREAM_SECRET`, `KIPS_OWNER_EMAIL`, SMTP_*, `GOOGLE_CLIENT_ID/SECRET`, `TELEGRAM_BOT_TOKEN/CHAT_ID`, `KIPS_TRUST_PROXY`), fail fast on missing/weak secrets; versioned migration runner with `schema_migrations` table (replaces rehearsal bootstrap for prod; local launchers keep working); static portal serving with cache headers; trust-proxy for nginx (`X-Forwarded-*`), secure cookies, CORS off, body size limit, security headers; graceful shutdown; `/healthz` + `/readyz` (DB + fence); structured JSON logs without prompts/keys; production `Dockerfile` (non-root, `NODE_ENV=production`) + `deploy/compose.prod.yaml` (app + postgres + backup job, joins external `omniroute` network, binds `127.0.0.1:4178`) + `deploy/nginx/kips.conf` (TLS, SSE: `proxy_buffering off`, long `proxy_read_timeout`) + `deploy/backup.sh` (pg_dump rotation + restore test) + `docs/operations.md` | `apps/api/src/server.ts`, `apps/api/src/config.ts`, `apps/api/src/migrate.ts`, `Dockerfile`, `deploy/**`, `docs/operations.md`, tests |
| **P8 Email, Google, alerts** | HTML+text templates (verify, reset, welcome, top-up approved, low/negative balance), SMTP wiring in prod server, Google OAuth enabled when env present (callback `KIPS_PUBLIC_URL/api/auth/callback/google`), owner alert center page + Telegram sender (rate-limited, retry, never includes secrets/prompts); alert kinds: model degraded, upstream unreachable, payment waiting, negative balance, overage spike | `apps/api/src/auth/mail.ts`, `apps/api/src/notify/**`, `apps/web/src/pages/OwnerAlerts.tsx`, tests |
| **P9 Docs + customer docs page** | Customer-facing **Docs** page in portal (base URL, auth, endpoints, supported params, errors, limits, examples per SDK incl. Cursor/Cline/Claude Code/Codex config), `docs/api.md`, update `docs/test-locally.md`, vault flow notes | `apps/web/src/pages/Docs.tsx`, `docs/api.md`, docs |

Shared UI touchpoints (routes/nav in `apps/web/src/routes.ts`, `Workspace.tsx`, `main.tsx`, `api.ts`) are pre-registered by the foundation with placeholder pages so packages don't edit the same lines.

### C. Integration & hardening (sequential, after packages)
- Merge packages in order P2 → P1 → P3 → P6 → P4 → P5 → P8 → P7 → P9; resolve conflicts; full suite.
- **Conformance suite** `tests/conformance/` run against (a) fake OmniRoute replaying recorded fixtures and (b) optionally the real OmniRoute (`KIPS_CONFORMANCE_URL/KEY`, owner-run): OpenAI SDK (node + python if available) chat non-stream/stream, tools round-trip, JSON schema, vision, embeddings, Anthropic SDK messages stream, Responses stream + previous_response_id; verifies billing rows and balances for each.
- Load/soak: 50 concurrent streams × 5 min against fake upstream; check memory, no leaked holds, fence recovery after kill.
- Security review pass (`security-review` skill): auth on every route, owner-only routes, CSRF/origin, SSRF on base URL, header injection, log redaction, negative-balance abuse (cap: refuse when tier balance ≤ 0; per-key caps).

## Files to modify (main)
`apps/api/src/app.ts` (split) · `apps/api/src/routes/**` (new) · `apps/api/src/gateway/{omniroute.ts→upstream-client.ts, sse.ts, estimate.ts, health.ts, contracts.ts, anthropic-sse.ts, responses-sse.ts, upstream.ts}` · `apps/api/src/billing/store.ts` · `apps/api/src/keys/keys.ts` · `apps/api/src/server.ts`, `config.ts`, `migrate.ts`, `notify/**`, `auth/mail.ts` · `db/migrations/013_production_gateway.sql` · `scripts/local/portal.ts` · `apps/web/src/{api.ts, routes.ts, main.tsx, Workspace.tsx}` · `apps/web/src/pages/{OwnerModels,Keys,Usage,Activity,Docs,OwnerAlerts}.tsx` · `apps/web/src/ui/chart.tsx` · `Dockerfile`, `deploy/**`, `docs/{operations,api,test-locally}.md` · tests under `tests/{gateway,contract,conformance,billing,portal,e2e}`.

## Reuse
- Session/owner/origin guards, fence, limiter: `apps/api/src/app.ts:135-172`, `gateway/limits.ts`.
- Tier routing + encrypted keys: `gateway/upstream.ts` (`createUpstreamStore`, `fetchUpstreamModels`, `sealApiKey`).
- Billing transaction + fence pattern: `billing/store.ts` `transaction()`, `lockAccount()`; fixed-point `billing/fixed.ts`.
- SSE parsing/termination logic to adapt: `gateway/omniroute.ts:140-345`.
- Shared completion handler (API + playground): `app.ts:392+ complete()`.
- UI kit (`apps/web/src/ui/*`), hooks (`useGuardedAction`, `useLatest`, `usePaged`), DataTable, BalanceStat.
- Test infra: `tests/helpers/setup.ts`, fake-upstream pattern in `tests/gateway/{upstream-tiers,playground}.test.ts`, `tests/scripts/native-db.sh` (Windows) and `disposable-db.sh` (Docker), portal `fixture.ts`, ui-review demos.
- SMTP mailer `auth/mail.ts`; Google provider `auth/auth.ts`.

## Steps
- [x] S0 Merge `restructure/portal-ui` → `development` (no conflicts expected), push; branch `feat/production-gateway`.
- [x] S1 Foundation A1–A4 (one worker, sequential): app split (no behavior change, all tests green) → contracts → migration 013 + bootstrap v13 → billing store v2 + tests → UI route placeholders.
- [x] S2 Launch P1–P9 in parallel worktrees (max 6 concurrent; P2+P6 small, can run first wave with P1, P5, P7, P8; P3, P4, P9 second wave once P1's upstream client lands since they reuse it).
- [x] S3 Review each package diff against its acceptance tests; merge in order; full suite after each merge.
- [ ] S4 Conformance + soak + security review; fix loop (fresh worker per failure, max 5 attempts).
- [ ] S5 Update `docs/` + vault changelog/flow notes; push; owner handoff with exact production checklist.

## Verification
- Every package ships tests; gate = `npx tsc --noEmit`, `npm run build`, `npm run test:portal:client`, portal Chromium + Firefox, all DB suites (`native-db.sh` on Windows, Docker suites on Linux), new `tests/conformance` against fake upstream.
- Billing invariants (property tests): balance + Σ holds + Σ charges − Σ funding conserved; hold never released twice; negative balance only via settle; refused when tier ≤ 0; per-key caps enforced under concurrency.
- Real-client checks against fake upstream with recorded OmniRoute fixtures: OpenAI node SDK, Anthropic SDK, curl SSE through nginx config (`proxy_buffering off`).
- Production rehearsal: `deploy/compose.prod.yaml` on local Docker with a fake OmniRoute container on the external network, nginx config lint (`nginx -t` in container), backup + restore drill, kill -9 app during streams → holds recovered, `/readyz` behavior.
- Owner acceptance (manual, real OmniRoute): connect tiers → models show "Ready for customers" only after both tests pass → customer runs Cursor/OpenAI SDK with tools + streaming → Activity/request log/generation lookup match OmniRoute cost headers.

## Execution rules for subagents
- Model `omni/codex/gpt-5.6-luna-max` (AGENTS policy), `isolation: "worktree"` per package, self-contained prompts with file ownership, contracts and acceptance tests.
- Process safety (AGENTS.md): never kill by name/pattern/port; port 0 + retained handles; disposable DBs only (`tests/scripts/native-db.sh`); never contact the real OmniRoute or real payments unless the owner runs the conformance step.
- No prompts/keys in logs, tests or vault notes. Each package ends with a commit on its branch; main agent verifies diffs and tests before merging; vault changelog entry per merged commit.

## Open risks
- OmniRoute field drops per provider: mitigated by conformance suite + clear upstream error passthrough.
- Estimated usage from OmniRoute (`estimated: true`) → billed as reported, flagged in request log.
- Negative balances are a credit risk → refuse new calls at ≤ 0, per-key caps, owner alert on overage spikes.
- Domain not bought: Google OAuth and real email links need `KIPS_PUBLIC_URL`; production checklist lists this as a launch gate.
