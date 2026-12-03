-- Reconciliation rows are manual-review history. Keep every historical row,
-- including duplicates written before repeat identity was enforced, while making
-- one row per identity the canonical row for all future inserts.
ALTER TABLE payment_reconciliation
  ADD COLUMN repeat_identity_active boolean NOT NULL DEFAULT true;

WITH ranked AS (
  SELECT id,
         row_number() OVER (
           PARTITION BY provider, order_id, amount_idr, currency, reason
           ORDER BY created_at, id
         ) AS occurrence
  FROM payment_reconciliation
)
UPDATE payment_reconciliation AS reconciliation
SET repeat_identity_active = false
FROM ranked
WHERE reconciliation.id = ranked.id
  AND ranked.occurrence > 1;

CREATE UNIQUE INDEX payment_reconciliation_repeat_identity
  ON payment_reconciliation (provider, order_id, amount_idr, currency, reason)
  WHERE repeat_identity_active;
