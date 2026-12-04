CREATE TABLE payment_reconciliation_resolution (
  reconciliation_id text PRIMARY KEY REFERENCES payment_reconciliation(id),
  action text NOT NULL CHECK (action IN ('credited', 'dismissed')),
  note text CHECK (note IS NULL OR length(note) BETWEEN 1 AND 500),
  ledger_id text REFERENCES billing_ledger(id),
  resolved_by text NOT NULL REFERENCES "user"(id),
  resolved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((action = 'credited' AND ledger_id IS NOT NULL) OR (action = 'dismissed' AND ledger_id IS NULL AND note IS NOT NULL))
);

CREATE FUNCTION payment_reconciliation_resolution_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'payment reconciliation resolutions are append-only';
END $$;
CREATE TRIGGER payment_reconciliation_resolution_immutable_guard BEFORE UPDATE OR DELETE ON payment_reconciliation_resolution
  FOR EACH ROW EXECUTE FUNCTION payment_reconciliation_resolution_immutable();

CREATE OR REPLACE FUNCTION payment_order_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'payment orders cannot be deleted'; END IF;
  IF NOT ((OLD.status = 'pending' AND (NEW.status = 'paid' OR (OLD.provider = 'sumopod' AND NEW.status IN ('failed', 'expired')))) OR
          (OLD.provider = 'sumopod' AND OLD.status IN ('failed', 'expired') AND NEW.status = 'paid')) OR
    (NEW.id, NEW.user_id, NEW.provider, NEW.amount_idr, NEW.credits, NEW.currency, NEW.created_at, NEW.quote_id, NEW.expires_at, NEW.qris_payload, NEW.unique_code_idr, NEW.tier, NEW.base_amount_idr, NEW.surcharge_idr, NEW.provider_payment_id, NEW.provider_link_url)
    IS DISTINCT FROM (OLD.id, OLD.user_id, OLD.provider, OLD.amount_idr, OLD.credits, OLD.currency, OLD.created_at, OLD.quote_id, OLD.expires_at, OLD.qris_payload, OLD.unique_code_idr, OLD.tier, OLD.base_amount_idr, OLD.surcharge_idr, OLD.provider_payment_id, OLD.provider_link_url)
  THEN RAISE EXCEPTION 'invalid payment order transition'; END IF;
  RETURN NEW;
END $$;

ALTER TABLE owner_alert DROP CONSTRAINT owner_alert_kind_check;
ALTER TABLE owner_alert ADD CONSTRAINT owner_alert_kind_check CHECK (kind IN ('model_degraded', 'upstream_unreachable', 'payment_waiting', 'negative_balance', 'overage_spike', 'test_failed', 'payment_fee_shortfall', 'payment_needs_review'));
