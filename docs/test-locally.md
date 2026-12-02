# Try Kips AI on Windows (no Docker)

From `D:\Projects\kips-ai`, run `npm run local`. A fresh checkout needs Node 24+, `npm ci`, and PostgreSQL 16 binaries; if installed elsewhere, set `KIPS_PG_BIN` to the `bin` directory. The launcher uses a new temporary database, not the installed database service. Open the exact loopback URL printed in the terminal. `npm run local:smoke` does the startup and customer login checks, then exits.

1. Log in as `customer@local.invalid` with the temporary password printed on startup. Choose the Rp 10,000 demo amount and select **Pay**. The order shows a unique amount, such as Rp 10,271: the chosen amount plus a code of Rp 1–999. Select **I've paid**. **Do not pay or scan the QR**: the merchant is synthetic.
2. In a private browser window sign in as `owner@local.invalid` with the same password and open `/owner/payments`. To show the **Confirm via WhatsApp** button to customers, set a WhatsApp number in *Payment confirmations*. The order is listed under *Open top-ups* with its exact amount. Select **Approve Rp …**. The merchant transaction ID is optional. Refresh the customer order: the balance becomes 10 demo tokens.
3. Create an API key in the customer portal. Use the printed URL plus `/v1` as the base URL in your OpenAI-compatible client; the default model is `fixture-enabled`. A test completion uses 5 demo credits. Refresh the portal to see the debit and call history.
4. Stop with Ctrl+C in the launch terminal. The native launcher is disposable: accounts, orders, keys and balances do not survive. For local persistent data, see [local Compose](local-compose.md).

## Optional: your own OmniRoute endpoint (native launcher)

Only select `KIPS_LOCAL_MODEL_MODE=omniroute` if you intend to send prompts to your own provider and accept its usage charges. In the same terminal set `KIPS_OMNI_BASE_URL` (HTTPS or loopback HTTP), `KIPS_OMNI_MODEL` (the exact model ID), `KIPS_OMNI_INPUT_BOUND`, `KIPS_OMNI_OUTPUT_BOUND` and `KIPS_OMNI_API_KEY` (inject from your local secret store; do not commit it or send it in chat). Then run `npm run local`. Set `KIPS_LOCAL_MODEL_MODE=fixture` to switch back on the next launch. The customer API key is separate from the upstream key.

Bounds are reservation ceilings, not a model tokenizer. Pick a conservative input ceiling for the model and an output cap it actually honors. The upstream must return valid final usage even for streams; missing or out-of-bounds usage does not debit the customer, but may still cost the upstream account. The adapter has been tested against a loopback test server, not your OmniRoute installation. Payments remain synthetic in both modes. Google and external email are not configured; use the seeded logins.
