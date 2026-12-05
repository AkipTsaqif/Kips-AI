# Production operations

This runbook deploys Kips AI on a Linux VPS next to OmniRoute. Nginx handles HTTPS. Kips listens on loopback. PostgreSQL has no public port.

## Optional upstream seeding

Set `KIPS_SEED_UPSTREAM_URL` and any of `KIPS_SEED_UPSTREAM_REGULAR_KEY`, `KIPS_SEED_UPSTREAM_PREMIUM_KEY`, and `KIPS_SEED_UPSTREAM_UNRESTRICTED_KEY` in the deployment environment. A URL is required when a key is set. Once the verified owner is available, the server validates each key and seeds only tiers without a connection. Existing owner settings are never replaced. Failed tiers log a code and do not prevent startup. Keep keys secret.

## 1. Buy the domain and set DNS

1. Buy a domain.
2. Create an `A` record for `kips.example.com` that points to the VPS IPv4 address.
3. Create an `AAAA` record only when the VPS has working IPv6.
4. Wait for DNS to resolve before requesting a certificate.

Use the real host name in `.env` and `deploy/nginx/kips.conf`. The example name is a placeholder.

## 2. Prepare the VPS

Install these packages:

- Docker Engine.
- The Docker Compose plugin.
- Git.
- OpenSSL.
- Nginx.
- Certbot and the Nginx or webroot plugin.

Allow inbound TCP ports 22, 80, and 443. Do not expose port 4178 or PostgreSQL.

## 3. Clone Kips and create `.env`

Clone the approved revision:

```sh
git clone <repository-url> kips-ai
cd kips-ai
git checkout <approved-commit>
cp deploy/.env.example .env
```

Edit `.env`. Set the real public origin, owner email, database values, and payment defaults.

Generate separate secrets. Run this command twice:

```sh
openssl rand -base64 48
```

Put the first value in `KIPS_AUTH_SECRET` and the second value in `KIPS_UPSTREAM_SECRET`. They must differ. Keep the values private.

Set `DATABASE_URL` to the private Compose database. Keep `POSTGRES_PASSWORD` URL-safe, or percent-encode it in `DATABASE_URL`.

Leave `KIPS_ALLOW_HTTP_ORIGIN` unset. Keep `KIPS_PORT=4178` for the supplied Compose and Nginx files. Set `KIPS_TRUST_PROXY=loopback,uniquelocal` unless the network layout needs a stricter value.

Production needs SMTP. Either fill all six `SMTP_*` values or set `KIPS_ALLOW_NO_EMAIL=1` only for a temporary emergency setup. A no-email setup cannot deliver verification links.

## 4. Find the OmniRoute Docker network

Kips must join the same Docker network as OmniRoute.

```sh
docker network ls
docker inspect <omniroute-container> --format '{{json .NetworkSettings.Networks}}'
```

Find the network name in the output. Put it in `OMNIROUTE_NETWORK`. The default is `omniroute_default`.

Do not create a second network with a similar name. The external network must already exist before the Kips stack starts.

## 5. Start the production stack

Validate the rendered Compose file first:

```sh
docker compose -f deploy/compose.prod.yaml config
```

Start the app, database, and backup loop:

```sh
docker compose -f deploy/compose.prod.yaml up -d --build
```

Check the containers:

```sh
docker compose -f deploy/compose.prod.yaml ps
docker inspect --format '{{.State.Health.Status}}' kips-ai-app-1
```

The exact app container name can differ when a Compose project name is set. Use the name shown by `docker compose ps`.

The app runs migrations at startup. The database is on the private Compose network. The backup service writes custom-format dumps to `deploy/backups/` and keeps 14 dumps.

## 6. Create and verify the owner

Configure HTTPS as described in step 7 before opening the public portal or using email verification links.

1. Open the portal at the public URL.
2. Sign up with the exact `KIPS_OWNER_EMAIL` address.
3. Open the verification link from the SMTP mailbox.
4. Sign in again after verification.
5. Confirm that owner pages are available.

There is no seeded production owner. The server keeps looking for the verified account that matches `KIPS_OWNER_EMAIL`.

## 7. Configure Nginx and Certbot

Create the Certbot webroot:

```sh
sudo mkdir -p /var/www/certbot
```

Request the first certificate with a temporary HTTP-only Nginx site, or with the standalone method when port 80 is free:

```sh
sudo certbot certonly --webroot -w /var/www/certbot -d kips.example.com
```

Copy the supplied configuration and replace the placeholder host name:

```sh
sudo cp deploy/nginx/kips.conf /etc/nginx/sites-available/kips.conf
sudo ln -s /etc/nginx/sites-available/kips.conf /etc/nginx/sites-enabled/kips.conf
sudo nginx -t
sudo systemctl reload nginx
```

If the distribution has a default site, remove only that site from `sites-enabled` after checking that it is not serving another application. Do not remove unrelated certificates or sites.

The configuration redirects HTTP to HTTPS, serves Certbot challenges, forwards `X-Forwarded-*` headers, and keeps SSE responses unbuffered. Check renewal:

```sh
sudo systemctl status certbot.timer
sudo certbot renew --dry-run
```

## 8. Connect OmniRoute models

Open **Owner models** in the portal. Test a model to measure hidden input overhead, or edit its values manually to override the measurement. Add the private OmniRoute URL. For a Compose service named `omniroute`, use:

```text
http://<omniroute-service>:20128/v1
```

Enter the OmniRoute key for the tier. Tick **trusted private network**. It tells Kips that this HTTP URL is allowed because it is on the private Docker network. Do not use this setting for a public URL.

Load the models. **Owner models** shows each customer-facing Kips name beside its upstream ID. Names use `kips/<tier>/<name>`, where the tier is `reg`, `pre`, or `unc`, and the name is the last segment of the upstream ID. If two upstream IDs in one tier share that last segment, Kips shows a warning and does not offer either model.

Set tier timeouts and default output hold. Set prices, then run basic and streaming tests until each model is Ready for customers.

## 9. Set payments and prices

### Default model prices

Use Kips names for models in `config/default-prices.json` and **Owner pricing**. At startup, `config/default-prices.json` fills prices only for models with no price. It never overwrites an owner price or creates another version for a priced model. A multiplier of x0 means free. Tier keys organize the file only; they do not route models. Restart to apply new entries. Set `KIPS_DEFAULT_PRICES_FILE` to override the file path.

In **Owner payments**:

1. Set the merchant QRIS payload.
2. Set the WhatsApp confirmation number.
3. Save the changes.

For the optional SumoPod QRIS gateway, see [SumoPod payments](payments-sumopod.md). It covers the provider variables, webhook setup, fee shortfalls, reconciliation, and switching back to manual payments.

### Review payments that need attention

Open **Owner payments → Needs review** for manual and SumoPod items. Check **Open** for items that need a decision and **Resolved** for past decisions. Each new item raises `payment_needs_review` after commit, on the dashboard and in Telegram if configured.

Review the payment evidence before you act. Use **Credit tokens** only for an eligible `late` or `balance_overflow` item. If the balance still overflows, the item stays open. Use **Dismiss** for any open item and enter a note of 1–500 characters. For a `mismatch`, refund or contact the customer first. These items are dismiss-only.

Kips stores each decision in an append-only record. For SumoPod details, see [Owner reconciliation](payments-sumopod.md#owner-reconciliation).

In **Owner pricing**:

1. Set the IDR-to-credit rate for each tier.
2. Set a multiplier for each customer model.
3. Save the changes.

Customers cannot use an unpriced model. A missing QRIS makes manual payment instructions unavailable.

## 10. Configure Google login

Create a Google OAuth web application. Add this exact redirect URI:

```text
${KIPS_PUBLIC_URL}/api/auth/callback/google
```

Replace `${KIPS_PUBLIC_URL}` with the real HTTPS origin, for example `https://kips.example.com`. Put the client ID and secret in `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Restart the app after changing `.env`:

```sh
docker compose -f deploy/compose.prod.yaml up -d
```

## 11. Configure SMTP

Use an app password or SMTP credential. Examples:

- Gmail: `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=465`, `SMTP_TLS=implicit`.
- Brevo: `SMTP_HOST=smtp-relay.brevo.com`, `SMTP_PORT=587`, `SMTP_TLS=starttls`.
- Zoho: `SMTP_HOST=smtp.zoho.com`, `SMTP_PORT=465`, `SMTP_TLS=implicit`.

Set `SMTP_USER`, `SMTP_PASSWORD`, and `SMTP_FROM` for the selected provider. Restart the app. Verify by signing up a test account and checking the verification email.

## 12. Configure Telegram alerts

1. Open Telegram and message `@BotFather`.
2. Create a bot and copy its token into `TELEGRAM_BOT_TOKEN`.
3. Send a message to the new bot from the owner chat.
4. Request updates:

```sh
curl "https://api.telegram.org/bot<TOKEN>/getUpdates"
```

5. Copy `message.chat.id` into `TELEGRAM_CHAT_ID`.
6. Restart the app.

Do not put the bot token in shell history, screenshots, or Git.

The owner alerts page lets the owner enable or disable negative-balance and large-overage alerts. An overage is the amount by which a call's actual charge exceeds the estimate held before the call. The threshold is measured in tokens charged, including the model multiplier, and defaults to 100,000. Set the threshold to 0 to turn off overage alerts.

## 13. Backups and restore drills

The backup container runs a dump every 24 hours. Run a manual dump when needed:

```sh
docker compose -f deploy/compose.prod.yaml exec backup /bin/sh /usr/local/bin/backup.sh dump
```

Run the non-destructive restore test against the newest dump:

```sh
docker compose -f deploy/compose.prod.yaml exec backup /bin/sh /usr/local/bin/backup.sh restore-test
```

The test restores into a new temporary database, runs sanity queries, and drops only that database. It does not replace production data. Keep a copy of the `deploy/backups/` directory on storage outside the VPS. Test a backup before relying on it.

## 14. Logs and health checks

Follow app logs:

```sh
docker compose -f deploy/compose.prod.yaml logs -f app
```

Check the public endpoints:

```sh
curl -fsS https://kips.example.com/healthz
curl -fsS https://kips.example.com/readyz
```

`/healthz` checks that the process is alive. `/readyz` checks PostgreSQL and the gateway fence. A 503 from `/readyz` means that traffic should not be sent to the app yet.

## 15. Upgrades

1. Run a manual backup and restore test.
2. Read the release notes and migration notes.
3. Fetch and check out the approved revision.
4. Build and restart the stack:

```sh
git fetch --all --tags
git checkout <approved-commit>
docker compose -f deploy/compose.prod.yaml up -d --build
```

5. Check `/healthz`, `/readyz`, logs, and the owner portal.

Never run `docker compose down -v` on the production stack. That removes the PostgreSQL volume.

## 16. Rollback

For an application-only problem, check out the previous approved revision and rebuild:

```sh
git checkout <previous-approved-commit>
docker compose -f deploy/compose.prod.yaml up -d --build
```

Check health and logs after the rollback. Do not blindly downgrade a database migration. If a migration is not backward-compatible, restore into a new PostgreSQL instance from a verified backup and switch over with a separate change plan.

## Launch gate

Use the ordered [production checklist](PRODUCTION-CHECKLIST.md), including the real-upstream conformance limitation, real payment test, backup restore drill and monitoring before customer launch.
