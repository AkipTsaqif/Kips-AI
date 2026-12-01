-- All monetary values are millionths of a credit; multipliers are millionths
-- of a credit per token. PostgreSQL bigint bounds apply.
CREATE TABLE billing_price (
  version bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  model text NOT NULL CHECK (length(model) > 0),
  multiplier bigint NOT NULL CHECK (multiplier >= 0),
  owner_id text NOT NULL REFERENCES "user" (id),
  effective_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX billing_price_model_version ON billing_price (model, version DESC);
CREATE TABLE billing_reservation (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES "user" (id),
  model text NOT NULL,
  price_version bigint NOT NULL REFERENCES billing_price (version),
  multiplier bigint NOT NULL CHECK (multiplier >= 0),
  input_bound bigint NOT NULL CHECK (input_bound >= 0),
  output_bound bigint NOT NULL CHECK (output_bound >= 0),
  hold_amount bigint NOT NULL CHECK (hold_amount >= 0),
  status text NOT NULL DEFAULT 'held' CHECK (status IN ('held', 'settled', 'released')),
  input_tokens bigint CHECK (input_tokens >= 0),
  output_tokens bigint CHECK (output_tokens >= 0),
  charge bigint CHECK (charge >= 0 AND charge <= hold_amount),
  CHECK ((status = 'settled' AND input_tokens IS NOT NULL AND output_tokens IS NOT NULL AND charge IS NOT NULL AND input_tokens <= input_bound AND output_tokens <= output_bound AND charge::numeric = (input_tokens::numeric + output_tokens::numeric) * multiplier::numeric) OR (status <> 'settled' AND input_tokens IS NULL AND output_tokens IS NULL AND charge IS NULL)),
  CHECK (hold_amount::numeric = (input_bound::numeric + output_bound::numeric) * multiplier::numeric)
);
CREATE TABLE billing_ledger (
  id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES "user" (id),
  reservation_id text UNIQUE REFERENCES billing_reservation (id),
  amount bigint NOT NULL,
  kind text NOT NULL CHECK (kind IN ('funding', 'charge')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((kind = 'funding' AND amount > 0 AND reservation_id IS NULL) OR (kind = 'charge' AND amount <= 0 AND reservation_id IS NOT NULL))
);
CREATE FUNCTION billing_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'billing history is immutable'; END $$;
CREATE TRIGGER billing_price_immutable BEFORE UPDATE OR DELETE ON billing_price FOR EACH ROW EXECUTE FUNCTION billing_immutable();
CREATE TRIGGER billing_ledger_immutable BEFORE UPDATE OR DELETE ON billing_ledger FOR EACH ROW EXECUTE FUNCTION billing_immutable();
CREATE FUNCTION billing_reservation_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'billing reservations cannot be deleted'; END IF;
  IF OLD.status <> 'held' OR NEW.status NOT IN ('settled', 'released') OR
     (NEW.id, NEW.user_id, NEW.model, NEW.price_version, NEW.multiplier, NEW.input_bound, NEW.output_bound, NEW.hold_amount)
       IS DISTINCT FROM
     (OLD.id, OLD.user_id, OLD.model, OLD.price_version, OLD.multiplier, OLD.input_bound, OLD.output_bound, OLD.hold_amount)
  THEN RAISE EXCEPTION 'invalid billing reservation transition'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER billing_reservation_transition_guard BEFORE UPDATE OR DELETE ON billing_reservation FOR EACH ROW EXECUTE FUNCTION billing_reservation_transition();
