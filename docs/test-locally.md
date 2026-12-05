# Try Kips AI on Windows (no Docker)

From `D:\Projects\kips-ai`, run `npm run local`. A fresh checkout needs Node 24+, `npm ci`, and PostgreSQL 16 binaries; if installed elsewhere, set `KIPS_PG_BIN` to the `bin` directory. The launcher uses a new temporary database, not the installed database service. Open the exact loopback URL printed in the terminal. `npm run local:smoke` does the startup and customer login checks, then exits.

1. Log in as `customer@local.invalid` with the temporary password printed on startup. Choose the Rp 10,000 demo amount and select **Pay**. The order shows a unique amount, such as Rp 10,271: the chosen amount plus a code of Rp 1–999. Select **I've paid**. **Do not pay or scan the QR**: the merchant is synthetic.
2. In a private browser window sign in as `owner@local.invalid` with the same password and open `/owner/payments`. To show the **Confirm via WhatsApp** button to customers, set a WhatsApp number in *Payment confirmations*. The order is listed under *Open top-ups* with its exact amount. Select **Approve Rp …**. The merchant transaction ID is optional. Refresh the customer order: the balance becomes 10 demo tokens.
3. Create an API key in the customer portal. Use the printed URL plus `/v1` as the base URL in your OpenAI-compatible client; the default model is `fixture-enabled`. A test completion uses 5 demo credits. Refresh the portal to see the debit and call history.
4. Stop with Ctrl+C in the launch terminal. The native launcher is disposable: accounts, orders, keys and balances do not survive. For local persistent data, see [local Compose](local-compose.md).

## Try the payment review page

Run `KIPS_LOCAL_DEMO_REVIEW=1 npm run local` in Git Bash. Sign in as `owner@local.invalid` and open `/owner/payments`. Under **Needs review**, credit the late item and dismiss the mismatch with a note. Check **Resolved**. In another browser window, sign in as `customer@local.invalid` and check the balance. These items are synthetic, and the local database is disposable.

## Seed local tier connections

Optionally create `keys.txt` at the repository root. It is gitignored; never commit keys. Use one line per tier, for example:

```text
# Omit tiers you do not want to seed
regular: your-regular-key
premium: your-premium-key
unrestricted: your-unrestricted-key
```

Set `KIPS_LOCAL_KEYS_FILE` to use another file and `KIPS_LOCAL_UPSTREAM_URL` to use another upstream URL. Missing files keep fixture mode. The launcher validates keys and skips already connected tiers. To re-seed a tier, disconnect it in Owner models and restart. Seeding does not run in `KIPS_LOCAL_MODEL_MODE=omniroute` mode.

## Connect your OmniRoute (Owner models page)

This is the recommended way to test real models. Your OmniRoute decides which models a key may use, so each Kips tier gets its own OmniRoute key. Customers can buy and use each tier.

1. Start `npm run local` **without** `KIPS_LOCAL_MODEL_MODE=omniroute`. The env mode below overrides the page.
2. Sign in as `owner@local.invalid` and open **Owner models** (`/owner/models`).
3. Enter the OmniRoute base URL (for example `https://omni.example.com/v1`; `/v1` is added if missing) and each tier API key from OmniRoute → API Keys on its tier card. Select **Connect and load models**. Kips calls OmniRoute `GET /v1/models` with that key and lists exactly the models it returns. A wrong key or URL is reported and nothing is saved.
4. On **Owner pricing**, set the top-up rate for each tier. The server default applies when no rate is set. Set a multiplier for each model; customers cannot call an unpriced model. Keep model names unique across tiers.
5. On **Top up**, the customer picks a tier. Create a customer API key and call a priced model through the printed URL plus `/v1`. The call deducts only that model’s tier balance. `GET /v1/models` lists the available models.

Notes:
- The key is stored AES-256-GCM encrypted in the database and never sent back to the browser (only its last 4 characters). The encryption secret is `KIPS_UPSTREAM_SECRET` (32+ characters); the disposable launcher falls back to its random auth secret, so the saved key is unreadable after restart — the database is thrown away anyway.
- **Reload models** re-reads `/v1/models` after you change the key's permissions in OmniRoute. If the reload fails, the previous list stays in use and the error is shown.
- Plain `http://` is accepted for loopback (`localhost`, `127.0.0.1`). For another host, the page asks you to confirm, because the key and prompts travel unencrypted. When Kips later runs next to the OmniRoute Docker container, use a loopback or private Docker-network address.
- Once a tier is connected, the built-in `fixture-enabled` test model is no longer offered. Disconnect all tiers to return to it.
- Input/output token limits are the reservation ceilings for models in the connected tier (defaults 16,000 / 4,000). The output limit is sent to OmniRoute as `max_tokens`.

## Test models (owner) and the Playground (customer)

- **Owner test:** on **Owner models**, each listed model has a **Test** button. It sends one short prompt (`Reply with the single word: OK`, at most 64 output tokens, never above the tier output limit) straight to OmniRoute with that tier's key and shows OK/failed, latency, tokens and the start of the reply. Owner tests are **not charged to any customer** and do not create reservations or ledger rows, but they do cost real upstream usage. Every test is logged under **Recent model tests** (table `owner_model_test`, append-only; the prompt is not stored, only a 280-character reply preview). A model that needs no price yet can be tested.
- **Playground:** customers open **Playground** (`/playground`), pick a model (the picker shows its tier), optionally set a system prompt, and chat. The conversation stays in the browser tab only. Each reply is billed exactly like an API call — same price, same tier balance, same limits — through the signed-in session, so no API key is needed in the browser. Under each reply: tier, input/output tokens, tokens processed and latency. In **Usage** these calls are labelled **Playground**. Replies are not streamed in this version.
- **Use this in code:** the panel next to the chat shows the current request as `curl`, Python or Node.js (OpenAI SDK) against `<printed URL>/v1`, with the placeholder `KIPS_API_KEY` — never a real key.

## Optional: a single fixed OmniRoute model from environment variables (native launcher)

Only select `KIPS_LOCAL_MODEL_MODE=omniroute` if you intend to send prompts to your own provider and accept its usage charges. In the same terminal set `KIPS_OMNI_BASE_URL` (HTTPS or loopback HTTP), `KIPS_OMNI_MODEL` (the exact model ID), `KIPS_OMNI_INPUT_BOUND`, `KIPS_OMNI_OUTPUT_BOUND` and `KIPS_OMNI_API_KEY` (inject from your local secret store; do not commit it or send it in chat). Then run `npm run local`. Set `KIPS_LOCAL_MODEL_MODE=fixture` to switch back on the next launch. The customer API key is separate from the upstream key.

Bounds are reservation ceilings, not a model tokenizer. Pick a conservative input ceiling for the model and an output cap it actually honors. The upstream must return valid final usage even for streams; missing or out-of-bounds usage does not debit the customer, but may still cost the upstream account. The adapter has been tested against a loopback test server, not your OmniRoute installation. Payments remain synthetic in both modes. Google and external email are not configured; use the seeded logins.


## Test the production gateway locally

Run `npm run local` and open the printed URL. The disposable launcher supplies a fixture model and seeded owner/customer; it is a rehearsal, not the production deployment. For a real or fake OmniRoute, connect each tier on **Owner models** using its URL and key; use trusted private HTTP only on a trusted network. Set tier rates and model multipliers, run basic and streaming model tests, and fund the demo customer. Real upstream calls cost money.

Use **Playground** to send a request, then inspect **Activity** and the request log. Create named API keys with model allowlists and per-tier periodic caps; test requests inside and above a cap. Demo payments are synthetic.

For database test files use PostgreSQL 16 and `KIPS_PG_BIN` if its binaries are not at the script default. Run small batches, for example:

```sh
timeout 300 sh tests/scripts/native-db.sh tests/gateway/upstream-tiers.test.ts
timeout 900 npm run test:conformance
timeout 1200 npm run test:soak
```

`native-db.sh` creates its own temporary cluster and a fresh database per file, uses an ephemeral loopback port, and stops only its own cluster. It has a per-file watchdog (`KIPS_TEST_FILE_TIMEOUT`, default 300 seconds); the soak script sets it to 600. Never stop an existing listener or database to make room. The conformance suite uses fixtures; the real-upstream check is currently skipped and its environment variables do not enable it. See [conformance](../tests/conformance/README.md).
