# SumoPod payments

SumoPod is an optional QRIS payment provider. Manual QRIS and WhatsApp remain
the fallback. Kips credits eligible payments after a verified SumoPod webhook.
An owner can also credit eligible reconciliation items after review.

## How the payment works

1. The customer requests a quote. The quote stores the base IDR amount and the
   token amount.
2. Kips calculates the surcharge. It then creates one SumoPod order for the
   payable amount. The order uses QRIS and expires in one hour.
3. SumoPod returns a payment link. Kips stores the link, payment ID, fee,
   net amount, status, and expiry.
4. The customer opens the SumoPod link and pays.
5. SumoPod sends a signed webhook to Kips.
6. Kips verifies the raw webhook body. It checks the order ID, payment ID,
   amount, currency, status, and payment time. A valid completed payment credits
   the tokens from the base amount. It does not credit tokens from the surcharge.

The customer portal shows the base amount, surcharge, and total. **Pay** opens
the SumoPod link in the same tab. After the customer returns to
`/top-up?order=<id>`, the portal polls the order status. Manual payment keeps its
existing QRIS and WhatsApp flow. The owner payments page has a SumoPod table with
the provider, surcharge, real fee, net amount, and fee-shortfall status.

## Surcharge

Kips uses the exported `sumopodSurcharge` calculation. All final amounts are
integer rupiah values:

```text
surcharge = ceil_to_100(base × (feePct + leewayPct) / 100 + feeFixed)
customer pays = base + surcharge
```

The default settings are 1.3% fee, 0.5% leeway, and Rp 0 fixed fee. For a
base amount of Rp 50,000:

```text
surcharge = ceil_to_100(Rp 50,000 × 1.8% + Rp 0) = Rp 900
customer pays = Rp 50,000 + Rp 900 = Rp 50,900
```

Tokens are calculated from Rp 50,000, not Rp 50,900. The provider fee and net
amount are stored for reconciliation.

## Environment variables

Set these in the deployment environment. Do not put real secrets in Git.

| Variable | Default | Use |
| --- | --- | --- |
| `KIPS_PUBLIC_URL` | No default; required | HTTPS origin used for the SumoPod return URL. |
| `KIPS_PAYMENT_PROVIDER` | `manual` when no SumoPod API key is set; otherwise `sumopod` | Selects the payment gateway. Set it explicitly in production. |
| `KIPS_SUMOPOD_BASE_URL` | `https://api-pay-sandbox.sumopod.com` | SumoPod API base URL. Use the production base URL for production. |
| `KIPS_SUMOPOD_API_KEY` | Empty | SumoPod API key. Required when `KIPS_PAYMENT_PROVIDER=sumopod`. |
| `KIPS_SUMOPOD_WEBHOOK_SECRET` | Empty; not usable | Svix secret from SumoPod webhook settings. Required when `KIPS_PAYMENT_PROVIDER=sumopod`. It must start with `whsec_`. |
| `KIPS_SUMOPOD_FEE_PCT` | `1.3` | Expected SumoPod QRIS fee percentage. |
| `KIPS_SUMOPOD_FEE_FIXED_IDR` | `0` | Expected fixed fee in rupiah. |
| `KIPS_SUMOPOD_LEEWAY_PCT` | `0.5` | Extra percentage buffer for fee changes. |
| `KIPS_SUMOPOD_TIMEOUT_MS` | `10000` | Maximum SumoPod create-payment request time in milliseconds. |

`KIPS_SUMOPOD_WEBHOOK_SECRET` is required even if the API key is valid. The
server refuses to start the SumoPod provider without it.

## Webhook setup

After the public domain and HTTPS certificate are ready, add this URL in SumoPod
Settings:

```text
https://<domain>/api/payments/sumopod/webhook
```

Subscribe to these events:

- `payment.completed`
- `payment.failed`
- `payment.expired`
- `payment.test`

Copy the SumoPod `whsec_...` signing secret into
`KIPS_SUMOPOD_WEBHOOK_SECRET`. Kips uses the Svix `svix-id`, `svix-timestamp`,
and `svix-signature` headers. Do not use the `X-Webhook-Token` alternative.

## Webhook and payment outcomes

- **Duplicate delivery.** Kips stores each `svix-id` once. A duplicate is a
  no-op and returns success. It cannot credit the order twice.
- **Wrong amount or IDs.** Kips requires the same Kips order ID and SumoPod
  payment ID. The amount must equal the stored payable amount. If SumoPod sends
  a currency, it must be `IDR`. A mismatch is recorded for reconciliation and
  never credits automatically. An unknown order still returns success so that
  SumoPod does not retry it forever.
- **Late payment.** Kips judges lateness by SumoPod's signed `paid_at`, not by
  webhook delivery time. A payment made before the Kips order expiry can still
  be credited when its webhook arrives late. A `paid_at` after expiry, or a
  payment for an order that is no longer pending, is recorded as `late` and is
  not credited automatically.
- **Failed or expired payment.** A pending order changes to `failed` or
  `expired`. It receives no credits.
- **Fee shortfall.** If the provider fee is greater than the stored surcharge,
  Kips raises the owner alert `payment_fee_shortfall`. Customer credits are
  unchanged. Credits still use the base amount only. The provider fee and net
  amount remain available for owner reconciliation.
- **Balance overflow.** Kips checks the customer balance, held reservations, and
  the order credits against `MAX_UNITS`. If the credit would overflow, Kips
  records `balance_overflow` for reconciliation and does not credit the order.
- **Test event.** `payment.test` is acknowledged. It does not create an order or
  add credits.

A bad Svix signature returns `401`. A malformed webhook returns `400`. These
responses do not credit an order.

## Owner reconciliation

Open **Owner payments → Needs review**. Use **Open** for unresolved items and
**Resolved** for past decisions. Kips raises `payment_needs_review` after the
database commit for each new item. The alert appears on the dashboard and in
Telegram if configured. Repeated items with the same provider, order, amount,
currency, and reason do not create another item.

1. Compare the SumoPod payment ID, order ID, payable amount, `paid_at`, fee,
   net amount, and settlement status with the Kips order.
2. For an eligible `late` or `balance_overflow` item, select **Credit tokens**.
   The order must exist, match the provider and amount, and not be paid.
3. If the balance still exceeds its limit, the credit fails and the item stays
   open. A SumoPod order marked `failed` or `expired` can become paid.
4. To dismiss any open item, select **Dismiss** and enter a note of 1–500
   characters. For example, enter `refunded` or `duplicate`.
5. For a `mismatch`, refund or contact the customer first. A `mismatch` item
   can only be dismissed. Do not credit an unverified or mismatched callback.

A successful credit adds the order's tokens to its tier once. Kips stores each
decision with the owner, time, action, note, and ledger entry where applicable.
These records are append-only and cannot be edited.

After a fee shortfall, check the real QRIS fee in SumoPod. Update
`KIPS_SUMOPOD_FEE_PCT`, `KIPS_SUMOPOD_FEE_FIXED_IDR`, or
`KIPS_SUMOPOD_LEEWAY_PCT` before the next payment.

## Switch back to manual payments

Set:

```text
KIPS_PAYMENT_PROVIDER=manual
```

Restart the application. The manual QRIS and WhatsApp flow is used again. The
SumoPod webhook secret is required only when the selected provider is
`sumopod`. Keep the SumoPod orders and their reconciliation history for follow-up.

## Security

- Verify the Svix signature against the raw, unparsed request body. The Svix
  library enforces a five-minute timestamp tolerance.
- Keep `KIPS_SUMOPOD_API_KEY` and `KIPS_SUMOPOD_WEBHOOK_SECRET` in the runtime
  environment only. Never log, print, commit, or return either secret.
- Use HTTPS for the public URL and webhook endpoint.
- Treat SumoPod `paid_at` and the signed webhook fields as payment evidence.
  Do not trust customer-supplied confirmation data.
