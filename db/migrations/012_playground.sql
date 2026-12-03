-- Model testing and playground.
-- 1. Calls made from the customer portal playground are billed exactly like API
--    calls; `source` only tells them apart in history. Existing rows are 'api'.
--    `source` is frozen with the other reservation identity columns.
-- 2. Owner model tests call OmniRoute without touching any customer balance.
--    Each test is logged so the upstream cost stays visible. The prompt and the
--    reply are not stored; only a short reply preview for the owner's own check.
ALTER TABLE billing_reservation ADD COLUMN source text NOT NULL DEFAULT 'api' CHECK (source IN ('api', 'playground'));

CREATE OR REPLACE FUNCTION billing_reservation_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'billing reservations cannot be deleted'; END IF;
  IF OLD.status <> 'held' OR NEW.status NOT IN ('settled', 'released') OR
     (NEW.id, NEW.user_id, NEW.model, NEW.price_version, NEW.multiplier, NEW.input_bound, NEW.output_bound, NEW.hold_amount, NEW.tier, NEW.source)
       IS DISTINCT FROM
     (OLD.id, OLD.user_id, OLD.model, OLD.price_version, OLD.multiplier, OLD.input_bound, OLD.output_bound, OLD.hold_amount, OLD.tier, OLD.source)
  THEN RAISE EXCEPTION 'invalid billing reservation transition'; END IF;
  RETURN NEW;
END $$;

CREATE TABLE owner_model_test (
  id text PRIMARY KEY,
  owner_id text NOT NULL REFERENCES "user" (id),
  tier text NOT NULL CHECK (tier IN ('regular', 'premium', 'unrestricted')),
  model text NOT NULL CHECK (length(model) BETWEEN 1 AND 300),
  ok boolean NOT NULL,
  latency_ms integer NOT NULL CHECK (latency_ms >= 0),
  input_tokens integer CHECK (input_tokens >= 0),
  output_tokens integer CHECK (output_tokens >= 0),
  finish_reason text,
  error text,
  reply_preview text CHECK (length(reply_preview) <= 280),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK ((ok AND error IS NULL AND input_tokens IS NOT NULL AND output_tokens IS NOT NULL) OR (NOT ok AND error IS NOT NULL))
);
CREATE INDEX owner_model_test_recent ON owner_model_test (created_at DESC, id DESC);
CREATE FUNCTION owner_model_test_append_only() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'owner_model_test is append-only'; END $$;
CREATE TRIGGER owner_model_test_immutable BEFORE UPDATE OR DELETE ON owner_model_test FOR EACH ROW EXECUTE FUNCTION owner_model_test_append_only();
