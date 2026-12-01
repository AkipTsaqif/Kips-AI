# ShopeePay QRIS top-ups (manual verification)

Kips AI generates an amount-filled QR from a static merchant template. It does not create a ShopeePay order, query ShopeePay, or receive settlement webhooks. Two orders for the same amount can show identical QR codes. The QR checksum does not prove payment.

1. The customer chooses an amount, checks the quoted credits, and opens an order. They scan the QR and submit their receipt transaction reference before the order expires. Their balance does not change.
2. In `/owner/payments`, the configured owner checks the successful incoming IDR transaction in their own merchant records. Confirm the beneficiary, customer/order, amount and transaction reference independently. Do not approve from a screenshot, an amount alone, or the customer's claim. If the records do not show a common reference, leave the order pending.
3. The owner enters the merchant reference and amount. Successful approval records one funding entry, links the order to it, and updates the balance in the same transaction. Retrying the same approval does not add credits. Competing claims to the same receipt stay unfunded for investigation. There is no force-approve control.

An expired order hides the QR, but a saved copy may still be payable outside Kips AI. A timely claim can be reviewed after expiry. Handle a late transfer or disputed receipt separately; do not ask the customer to pay a second time to resolve it.

## Local use only

The disposable `npm run local:pricing` demo uses a **synthetic merchant template**, not a payable QR. Use the temporary customer and owner logins in separate browser profiles. It requires local Docker. `npm run test:manual` covers QR generation and database settlement; `npm run test:portal:integrated` exercises the built portal through both accounts and owner approval in Chromium.

Manual mode is opt-in through `createApp({ownerAccountId, payments: {manualShopeePay: {staticPayload}, minIdr, maxIdr, presets, creditsPerIdr}, ...})`. The rate is in millionths of a credit per rupiah. Use migration 006 after 001–005. Do not put a real template in the frontend bundle, tests or Git. Before enabling real payments, verify that the template scans to the correct merchant and amount and that the merchant and payer receipts expose a reliably matchable reference. Production startup remains disabled.
