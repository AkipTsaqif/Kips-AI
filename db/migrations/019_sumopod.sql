ALTER TABLE payment_order
  ADD COLUMN base_amount_idr bigint,
  ADD COLUMN surcharge_idr bigint,
  ADD COLUMN provider_payment_id text UNIQUE,
  ADD COLUMN provider_link_url text,
  ADD COLUMN provider_fee_idr bigint,
  ADD COLUMN provider_net_idr bigint,
  ADD COLUMN provider_status text,
  ADD COLUMN paid_at timestamptz;

CREATE TABLE payment_webhook_event (
  svix_id text PRIMARY KEY,
  provider text NOT NULL,
  event_type text NOT NULL,
  order_id text NOT NULL,
  received_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE FUNCTION payment_webhook_event_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'payment webhook events are append-only';
END $$;
CREATE TRIGGER payment_webhook_event_immutable_guard BEFORE UPDATE OR DELETE ON payment_webhook_event
  FOR EACH ROW EXECUTE FUNCTION payment_webhook_event_immutable();

CREATE OR REPLACE FUNCTION payment_order_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'payment orders cannot be deleted'; END IF;
  IF OLD.status <> 'pending' OR NEW.status <> 'paid' OR
    (NEW.id, NEW.user_id, NEW.provider, NEW.amount_idr, NEW.credits, NEW.currency, NEW.created_at, NEW.quote_id, NEW.expires_at, NEW.qris_payload, NEW.unique_code_idr, NEW.tier, NEW.base_amount_idr, NEW.surcharge_idr, NEW.provider_payment_id, NEW.provider_link_url)
    IS DISTINCT FROM (OLD.id, OLD.user_id, OLD.provider, OLD.amount_idr, OLD.credits, OLD.currency, OLD.created_at, OLD.quote_id, OLD.expires_at, OLD.qris_payload, OLD.unique_code_idr, OLD.tier, OLD.base_amount_idr, OLD.surcharge_idr, OLD.provider_payment_id, OLD.provider_link_url)
  THEN RAISE EXCEPTION 'invalid payment order transition'; END IF;
  RETURN NEW;
END $$;
