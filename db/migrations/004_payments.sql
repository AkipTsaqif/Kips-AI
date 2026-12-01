CREATE TABLE payment_order (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES "user" (id),
  provider text NOT NULL CHECK (length(provider) > 0),
  amount_idr bigint NOT NULL CHECK (amount_idr > 0),
  credits bigint NOT NULL CHECK (credits > 0),
  currency text NOT NULL CHECK (currency = 'IDR'),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'paid')),
  ledger_id text UNIQUE REFERENCES billing_ledger (id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((status = 'pending' AND ledger_id IS NULL) OR (status = 'paid' AND ledger_id IS NOT NULL))
);
CREATE INDEX payment_order_user_created ON payment_order (user_id, created_at DESC);
CREATE FUNCTION payment_order_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'payment orders cannot be deleted'; END IF;
  IF OLD.status <> 'pending' OR NEW.status <> 'paid' OR
    (NEW.id, NEW.user_id, NEW.provider, NEW.amount_idr, NEW.credits, NEW.currency, NEW.created_at, NEW.quote_id, NEW.expires_at, NEW.qris_payload)
    IS DISTINCT FROM (OLD.id, OLD.user_id, OLD.provider, OLD.amount_idr, OLD.credits, OLD.currency, OLD.created_at, OLD.quote_id, OLD.expires_at, OLD.qris_payload)
  THEN RAISE EXCEPTION 'invalid payment order transition'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payment_order_transition_guard BEFORE UPDATE OR DELETE ON payment_order FOR EACH ROW EXECUTE FUNCTION payment_order_transition();
CREATE TABLE payment_quote (
 id text PRIMARY KEY, user_id text NOT NULL REFERENCES "user" (id), amount_idr bigint NOT NULL CHECK (amount_idr > 0), credits bigint NOT NULL CHECK (credits > 0), expires_at timestamptz NOT NULL
);
ALTER TABLE payment_order ADD COLUMN quote_id text NOT NULL UNIQUE REFERENCES payment_quote(id);
ALTER TABLE payment_order ADD COLUMN expires_at timestamptz NOT NULL;
CREATE TABLE payment_reconciliation (
 id text PRIMARY KEY, provider text NOT NULL, order_id text NOT NULL, amount_idr text NOT NULL, currency text NOT NULL, reason text NOT NULL, created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE payment_order ADD COLUMN qris_payload text;
