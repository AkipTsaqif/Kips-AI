# Production launch checklist

**MUST** means complete before accepting customers. **Later** means optional after launch. Follow [operations](operations.md) for commands and recovery detail. Do not expose PostgreSQL or port 4178 publicly.

1. **MUST — Domain and host.** Buy a domain; point its DNS A record to the VPS IPv4. Install Docker Compose, Git, OpenSSL, Nginx and Certbot. Allow ports 22, 80 and 443.
2. **MUST — Clone and configure.** Clone the approved revision, then `cp deploy/.env.example .env`. Restrict access to `.env` and never commit it. Set the following:

   | Variables | Requirement / purpose |
   | --- | --- |
   | `NODE_ENV` | production (image sets it). |
   | `POSTGRES_DB`, `POSTGRES_USER` | Database name and user; example defaults are kips. |
   | `POSTGRES_PASSWORD`, `DATABASE_URL` | Required; matching database password and private `postgres://...@db:5432/...` URL. URL-encode special characters in the URL. |
   | `KIPS_PUBLIC_URL` | Required HTTPS origin, no trailing slash. |
   | `KIPS_ALLOW_HTTP_ORIGIN` | Leave unset in production; `1` permits HTTP only for a deliberate rehearsal. |
   | `KIPS_AUTH_SECRET`, `KIPS_UPSTREAM_SECRET` | Required, different, at least 32 characters. Run `openssl rand -base64 48` separately for each. Preserve both across restarts. |
   | `KIPS_OWNER_EMAIL` | Required email of the verified owner account. |
   | `KIPS_HOST`, `KIPS_PORT`, `KIPS_TRUST_PROXY`, `KIPS_OWNER_POLL_MS` | Defaults `0.0.0.0`, `4178`, `loopback,uniquelocal`, `30000`; adjust only for the deployment topology. |
   | `KIPS_ALLOW_NO_EMAIL` | Keep `0` for launch; `1` allows no SMTP but cannot deliver verification email. |
   | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`, `SMTP_TLS` | All six required together for production email; TLS is `implicit` or `starttls`. Test delivery. |
   | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Optional pair; both required if Google sign-in is offered. |
   | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | Optional pair; both required for Telegram alerts. |
   | `KIPS_TOPUP_MIN_IDR`, `KIPS_TOPUP_MAX_IDR`, `KIPS_TOPUP_PRESETS`, `KIPS_CREDITS_PER_IDR` | Payment limits, preset amounts and default credit rate; verify example values. |
   | `KIPS_FALLBACK_QRIS` | Optional emergency fallback; prefer Owner payments. |
   | `KIPS_RPM`, `KIPS_CONCURRENCY` | Account limits; defaults 60 and 4. |
   | `OMNIROUTE_NETWORK` | Existing Docker network name; default `omniroute_default`. |
   | `BACKUP_RETENTION`, `BACKUP_INTERVAL_SECONDS` | Defaults 14 backups and 86400 seconds. |

3. **MUST — Connect the network.** Use `docker network ls` and `docker inspect <omniroute-container>` to identify OmniRoute's existing Docker network. Set `OMNIROUTE_NETWORK` to that name; Compose joins the app to it. Do not create a lookalike network.
4. **MUST — Start stack.** Run `docker compose -f deploy/compose.prod.yaml config`, then `docker compose -f deploy/compose.prod.yaml up -d --build`. Migrations run at startup. Check `docker compose -f deploy/compose.prod.yaml ps` and logs.
5. **MUST — HTTPS.** Provision the first certificate with Certbot using a temporary HTTP site or standalone method, then configure `deploy/nginx/kips.conf` with the real hostname and certificate paths. Install it as the Nginx site, run `nginx -t`, reload, and test Certbot renewal. See [operations](operations.md#7-configure-nginx-and-certbot).
6. **MUST — Owner.** Sign up with `KIPS_OWNER_EMAIL`, verify the email link, sign in and confirm owner access. SMTP must already be configured and delivering mail.
7. **MUST — Models and pricing.** In Owner models, connect each tier using `http://<omniroute-service>:20128/v1`, its OmniRoute key and **trusted private network**. This transmits keys and prompts unencrypted: only use an isolated trusted network. Set appropriate input/output bounds, timeouts and default output hold. In Owner pricing set the rate for each tier and multiplier for each model. Run each model's **Test** (basic and stream) until it says **Ready for customers**; investigate any failure. Owner tests incur upstream cost.
8. **MUST — Payments.** In Owner payments set the real static merchant QRIS and WhatsApp confirmation number. Test the customer instructions and owner approval flow with a small real payment, confirm the actual funds and exact order before approving, and verify the correct tier credit.
9. **MUST — Real-upstream validation before promising compatibility.** The current [conformance README](../tests/conformance/README.md) says real OmniRoute checks are **not implemented and skipped**: `KIPS_CONFORMANCE_URL`, `KIPS_CONFORMANCE_KEY`, and `KIPS_CONFORMANCE_MODEL` do not enable them. From a development machine run the fixture suite with `npm run test:conformance`, then separately validate each intended real model and SDK manually, including streaming and usage. Do not claim the automated real-upstream gate passed; implement it before relying on it.
10. **MUST — Backups.** Store backups off the VPS and run `docker compose -f deploy/compose.prod.yaml exec backup /bin/sh /usr/local/bin/backup.sh restore-test`; verify the result and practice recovery. Never use `docker compose down -v` on production.
11. **MUST — Monitoring and rollback.** Monitor `/healthz`, `/readyz`, logs, owner alerts and payment queues; test the alert delivery channel used by the operator. Record the previous approved revision and a verified backup. For application rollback check out the previous revision and rebuild; do not blindly downgrade migrations. For incompatible schema changes plan a restore to a separate database. See [operations](operations.md#16-rollback).
12. **Later — Google sign-in.** If offered, register `${KIPS_PUBLIC_URL}/api/auth/callback/google` with the actual HTTPS origin, set both Google variables, restart, and test login.
13. **Later — Telegram.** Create a bot via BotFather, obtain the private chat ID, set both Telegram variables, restart and test delivery. Never expose its token. SMTP verification remains a launch gate regardless.
