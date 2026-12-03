-- Manual ShopeePay without customer receipt references.
--
-- Each manual order adds a small unique code (Rp 1-999) to the chosen amount so
-- the owner can match an incoming merchant transaction by its exact amount.
-- amount_idr stays the amount the customer must pay (base + code); the code is
-- recorded separately for display. Credits are unchanged by the code.
ALTER TABLE payment_order
  ADD COLUMN unique_code_idr integer NOT NULL DEFAULT 0 CHECK (unique_code_idr BETWEEN 0 AND 999);

CREATE OR REPLACE FUNCTION payment_order_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'payment orders cannot be deleted'; END IF;
  IF OLD.status <> 'pending' OR NEW.status <> 'paid' OR
    (NEW.id, NEW.user_id, NEW.provider, NEW.amount_idr, NEW.credits, NEW.currency, NEW.created_at, NEW.quote_id, NEW.expires_at, NEW.qris_payload, NEW.unique_code_idr)
    IS DISTINCT FROM (OLD.id, OLD.user_id, OLD.provider, OLD.amount_idr, OLD.credits, OLD.currency, OLD.created_at, OLD.quote_id, OLD.expires_at, OLD.qris_payload, OLD.unique_code_idr)
  THEN RAISE EXCEPTION 'invalid payment order transition'; END IF;
  RETURN NEW;
END $$;

-- Unique-amount allocation scans open manual orders by amount.
CREATE INDEX payment_order_manual_open_amount
  ON payment_order (amount_idr)
  WHERE provider = 'shopeepay-manual' AND status = 'pending';

-- A claim now means "the customer reported paying" (or the owner approved an
-- order directly). Receipt references are no longer collected; existing ones
-- are kept for history.
ALTER TABLE payment_manual_claim
  ALTER COLUMN payer_reference DROP NOT NULL,
  ALTER COLUMN payer_reference_normalized DROP NOT NULL,
  ADD CONSTRAINT payment_manual_claim_payer_pair
    CHECK ((payer_reference IS NULL) = (payer_reference_normalized IS NULL)),
  ADD COLUMN created_by text REFERENCES "user" (id);

-- The merchant transaction reference is optional on approval. When present it
-- stays globally unique (payment_manual_claim_transaction_ref).
ALTER TABLE payment_manual_claim DROP CONSTRAINT payment_manual_claim_check;
ALTER TABLE payment_manual_claim ADD CONSTRAINT payment_manual_claim_state CHECK (
  (status = 'pending' AND transaction_ref IS NULL AND transaction_ref_normalized IS NULL AND approved_amount_idr IS NULL AND approved_by IS NULL AND approved_at IS NULL AND ledger_id IS NULL)
  OR
  (status = 'approved' AND (transaction_ref IS NULL) = (transaction_ref_normalized IS NULL) AND approved_amount_idr IS NOT NULL AND approved_by IS NOT NULL AND approved_at IS NOT NULL AND ledger_id IS NOT NULL)
);

-- Owner contact shown to customers after paying. Append-only like other owner
-- settings; the latest row wins and a NULL number clears it.
CREATE TABLE payment_contact (
  version bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  whatsapp_number text CHECK (whatsapp_number ~ '^[1-9][0-9]{7,14}$'),
  owner_id text NOT NULL REFERENCES "user" (id),
  effective_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE FUNCTION payment_contact_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'payment_contact is append-only';
END;
$$;
CREATE TRIGGER payment_contact_immutable BEFORE UPDATE OR DELETE ON payment_contact
  FOR EACH ROW EXECUTE FUNCTION payment_contact_append_only();
