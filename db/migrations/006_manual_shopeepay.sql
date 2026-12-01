-- Manual ShopeePay claims are deliberately not unique by payer reference:
-- customer-submitted references are untrusted and competing claims must remain
-- possible until the owner verifies the merchant transaction.
CREATE TABLE payment_manual_claim (
  id text PRIMARY KEY,
  order_id text NOT NULL UNIQUE REFERENCES payment_order (id),
  user_id text NOT NULL REFERENCES "user" (id),
  payer_reference text NOT NULL CHECK (length(payer_reference) BETWEEN 1 AND 256),
  payer_reference_normalized text NOT NULL CHECK (length(payer_reference_normalized) BETWEEN 1 AND 256),
  claimed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved')),
  review_required boolean NOT NULL DEFAULT false,
  review_reason text,
  review_marked_at timestamptz,
  review_marked_by text REFERENCES "user" (id),
  transaction_ref text,
  transaction_ref_normalized text,
  approved_amount_idr bigint,
  approved_by text REFERENCES "user" (id),
  approved_at timestamptz,
  ledger_id text UNIQUE REFERENCES billing_ledger (id),
  CHECK (
    (status = 'pending' AND transaction_ref IS NULL AND transaction_ref_normalized IS NULL AND approved_amount_idr IS NULL AND approved_by IS NULL AND approved_at IS NULL AND ledger_id IS NULL)
    OR
    (status = 'approved' AND transaction_ref IS NOT NULL AND transaction_ref_normalized IS NOT NULL AND approved_amount_idr IS NOT NULL AND approved_by IS NOT NULL AND approved_at IS NOT NULL AND ledger_id IS NOT NULL)
  ),
  CHECK ((review_required = false AND review_marked_at IS NULL AND review_marked_by IS NULL) OR (review_required = true AND review_marked_at IS NOT NULL AND review_marked_by IS NOT NULL))
);

-- This is the customer-side idempotency identity. It is intentionally scoped to
-- one order and one customer; it does not reserve a receipt reference globally.
CREATE UNIQUE INDEX payment_manual_claim_idempotency
  ON payment_manual_claim (order_id, user_id, payer_reference_normalized);
CREATE INDEX payment_manual_claim_pending
  ON payment_manual_claim (claimed_at, id)
  WHERE status = 'pending';
CREATE INDEX payment_manual_claim_order
  ON payment_manual_claim (order_id, claimed_at, id);

-- Merchant transaction references are unique after the same conservative
-- normalization used by the API. Only a successful approval reserves one.
CREATE UNIQUE INDEX payment_manual_claim_transaction_ref
  ON payment_manual_claim (transaction_ref_normalized)
  WHERE transaction_ref_normalized IS NOT NULL;

-- A claim is linked to the order's customer as well as to the order. The
-- composite foreign key prevents a caller from ever inserting a mismatched
-- user_id through direct SQL or a future code path.
CREATE UNIQUE INDEX payment_order_id_user_unique
  ON payment_order (id, user_id);
ALTER TABLE payment_manual_claim
  ADD CONSTRAINT payment_manual_claim_order_user_fk
  FOREIGN KEY (order_id, user_id) REFERENCES payment_order (id, user_id);

-- An approval/review actor is retained independently of mutable claim state.
CREATE TABLE payment_manual_claim_audit (
  id text PRIMARY KEY,
  claim_id text NOT NULL REFERENCES payment_manual_claim (id),
  actor_id text NOT NULL REFERENCES "user" (id),
  action text NOT NULL CHECK (action IN ('approved', 'held')),
  transaction_ref text,
  amount_idr bigint,
  reason text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE UNIQUE INDEX payment_manual_claim_audit_claim_action
  ON payment_manual_claim_audit (claim_id, action);
