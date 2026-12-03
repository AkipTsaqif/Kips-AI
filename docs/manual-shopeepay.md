# ShopeePay QRIS top-ups (manual verification)

Kips AI generates an amount-filled QR from your static ShopeePay merchant QRIS. It does not create a ShopeePay order, query ShopeePay, or receive settlement webhooks. The QR checksum does not prove payment. Use this mode until a payment gateway is added.

## How a payment is matched: unique amounts

Each order adds a **unique code of Rp 1–999** to the amount that the customer chose. For example, Rp 50,000 becomes Rp 50,137. Tokens are calculated from the chosen amount only, so the code is a small extra margin. While an order is open, no other open order has the same payable amount. An order is open when it is pending and either the customer marked it as paid or it was created in the last 3 days (`MANUAL_MATCH_WINDOW`). Thus the exact incoming amount in your merchant records identifies the order. The amount is set in the QR (tag 54), so the customer does not type it.

## Flow

1. The customer chooses an amount and selects **Pay**. The page shows the QR, the exact amount to pay, and a short order code (`KP-XXXXXXXX`).
2. The customer pays, then selects **I've paid**. If you set a WhatsApp number, a **Confirm via WhatsApp** button opens a chat that contains the amount and order code. Selecting I've paid does not change the balance.
3. In `/owner/payments`, *Open top-ups* lists each order with its exact amount, the customer email, and whether the customer marked it as paid. Find the incoming transaction with **exactly that amount** in your ShopeePay merchant app, then select **Approve Rp …**. You can also approve an order that the customer did not mark as paid, for example when they only sent a message.
4. Approval adds one funding entry, marks the order paid, and updates the balance in one transaction. If you approve again, no more tokens are added. The approval must state the order's exact amount, so you cannot approve the wrong row by accident.

The **merchant transaction ID** field is optional. If you enter an ID, it is saved in the audit record, and the server refuses the same ID for a different order. Do not approve from a screenshot or a claim alone: the payment must appear in your merchant records.

If 999 open orders already use the same chosen amount, new orders for that amount are refused with `payments_busy` until some of those orders are approved or become older than 3 days.

An expired order hides the QR, but a saved copy can still be paid outside Kips AI. The customer can still select I've paid after expiry, and the order stays in your queue. Handle a late transfer or a disputed payment separately. Do not ask the customer to pay a second time.

Claims made under the old receipt-reference flow keep their reference for history. If such a claim was held for review (`review_required`), the approve button is disabled.

## Settings (Owner payments page)

- **Payment confirmations**: your WhatsApp number. Write it with the country code (`6281…`). A number that starts with `08…` is converted to `628…`. Leave the field empty to remove the WhatsApp button.
- **Payment QR code**: your ShopeePay static QRIS. Paste the text or upload an image. New orders use the latest QRIS. Existing orders keep their QR.

## Local use only

The disposable launchers (`npm run local`, `npm run local:pricing`) use a **synthetic merchant template**, not a payable QR. Use the temporary customer and owner logins in separate browser profiles. `npm run test:manual` covers QR generation, unique-amount allocation and database settlement. `npm run test:portal:integrated` runs the built portal through both accounts and owner approval in Chromium.

Manual mode is opt-in through `createApp({ownerAccountId, payments: {manualShopeePay: {staticPayload}, minIdr, maxIdr, presets, creditsPerIdr}, ...})`. Apply migrations 001–009 in order. Do not put a real template in the frontend bundle, tests or Git. Before you enable real payments, scan the QR and make sure it shows the correct merchant and amount. Production startup remains disabled.
