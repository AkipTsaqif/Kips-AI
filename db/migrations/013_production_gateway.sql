-- Production gateway foundation (owner decisions 2026-12-03).
--
-- 1. Request-sized holds: a hold is now estimated from the request, so real usage
--    may exceed it. The old CHECKs (charge <= hold, usage <= bound) are replaced by:
--    charge must equal (input + output) x multiplier, may exceed the hold, and the
--    tier balance may go negative. A negative tier blocks new calls in that tier
--    (enforced in code), so the account cannot keep spending without a top-up.
-- 2. Per-request observability columns (tokens, cached/reasoning, latency, TTFT,
--    streamed/cancelled, finish reasons, upstream cost) for the customer request log.
-- 3. API key names, model allowlist and per-tier token caps per period.
-- 4. Tier settings for timeouts, default output hold and private-network HTTP.
-- 5. Passive model health, owner alerts, and Responses-API ownership tracking.

-- 1. Balances may go negative through a settled charge only.
ALTER TABLE customer_tier_balance DROP CONSTRAINT customer_tier_balance_credits_check;
ALTER TABLE customer_tier_balance ADD CONSTRAINT customer_tier_balance_credits_check CHECK (credits >= -9223372036854775807);
-- The legacy single balance mirrors the regular tier during the transition.
ALTER TABLE customer_balance DROP CONSTRAINT customer_balance_credits_check;
ALTER TABLE customer_balance ADD CONSTRAINT customer_balance_credits_check CHECK (credits >= -9223372036854775807);

-- 2. Reservation columns and relaxed CHECKs.
ALTER TABLE billing_reservation
  ADD COLUMN api_key_id text REFERENCES api_key (id),
  ADD COLUMN endpoint text NOT NULL DEFAULT 'chat' CHECK (endpoint IN ('chat', 'embeddings', 'messages', 'responses')),
  ADD COLUMN hold_input bigint CHECK (hold_input >= 0),
  ADD COLUMN hold_output bigint CHECK (hold_output >= 0),
  ADD COLUMN cached_tokens bigint CHECK (cached_tokens >= 0),
  ADD COLUMN reasoning_tokens bigint CHECK (reasoning_tokens >= 0),
  ADD COLUMN usage_estimated boolean NOT NULL DEFAULT false,
  ADD COLUMN streamed boolean NOT NULL DEFAULT false,
  ADD COLUMN cancelled boolean NOT NULL DEFAULT false,
  ADD COLUMN finish_reason text,
  ADD COLUMN native_finish_reason text,
  ADD COLUMN error_code text,
  ADD COLUMN latency_ms integer CHECK (latency_ms >= 0),
  ADD COLUMN ttft_ms integer CHECK (ttft_ms >= 0),
  ADD COLUMN upstream_request_id text,
  ADD COLUMN upstream_provider text,
  ADD COLUMN upstream_cost_usd numeric(20, 10) CHECK (upstream_cost_usd >= 0),
  ADD COLUMN overage bigint CHECK (overage >= 0);

-- Rows written before this migration keep the old semantics; fill the new columns
-- so the replacement CHECK is satisfiable for every historical row.
-- The transition trigger rejects updates to terminal rows, so the controlled
-- backfill runs with it disabled inside this migration's transaction.
ALTER TABLE billing_reservation DISABLE TRIGGER billing_reservation_transition_guard;
UPDATE billing_reservation SET hold_input = input_bound, hold_output = output_bound,
  overage = CASE WHEN status = 'settled' THEN GREATEST(charge - hold_amount, 0) END;
ALTER TABLE billing_reservation ENABLE TRIGGER billing_reservation_transition_guard;

-- Drop every pre-013 CHECK that ties usage, charge or hold to the tier bounds, by
-- definition rather than by name (anonymous CHECKs get generated names):
--   charge <= hold_amount, input/output_tokens <= bound, hold = (bounds) x multiplier.
DO $$
DECLARE constraint_name text;
BEGIN
  FOR constraint_name IN
    SELECT conname FROM pg_constraint
     WHERE conrelid = 'billing_reservation'::regclass AND contype = 'c'
       AND (pg_get_constraintdef(oid) LIKE '%input_tokens <= input_bound%'
         OR pg_get_constraintdef(oid) LIKE '%charge <= hold_amount%'
         OR (pg_get_constraintdef(oid) LIKE '%hold_amount%' AND pg_get_constraintdef(oid) LIKE '%input_bound%' AND pg_get_constraintdef(oid) NOT LIKE '%hold_input%'))
  LOOP
    EXECUTE format('ALTER TABLE billing_reservation DROP CONSTRAINT %I', constraint_name);
  END LOOP;
END $$;
ALTER TABLE billing_reservation ADD CONSTRAINT billing_reservation_charge_nonnegative CHECK (charge IS NULL OR charge >= 0);
ALTER TABLE billing_reservation ADD CONSTRAINT billing_reservation_check CHECK (
  (status = 'settled' AND input_tokens IS NOT NULL AND output_tokens IS NOT NULL AND charge IS NOT NULL
    AND charge::numeric = (input_tokens::numeric + output_tokens::numeric) * multiplier::numeric)
  OR (status <> 'settled' AND input_tokens IS NULL AND output_tokens IS NULL AND charge IS NULL)
);
ALTER TABLE billing_reservation ADD CONSTRAINT billing_reservation_hold_check CHECK (
  hold_amount::numeric = (COALESCE(hold_input, input_bound)::numeric + COALESCE(hold_output, output_bound)::numeric) * multiplier::numeric
);
ALTER TABLE billing_reservation ADD CONSTRAINT billing_reservation_overage_math CHECK (
  overage IS NULL OR (charge IS NOT NULL AND overage::numeric = GREATEST(charge::numeric - hold_amount::numeric, 0))
);

-- The frozen identity tuple grows with the new key/endpoint/hold columns. Usage
-- statistics and settle/release fields stay mutable, as before.
CREATE OR REPLACE FUNCTION billing_reservation_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'billing reservations cannot be deleted'; END IF;
  IF OLD.status <> 'held' OR NEW.status NOT IN ('settled', 'released') OR
     (NEW.id, NEW.user_id, NEW.model, NEW.price_version, NEW.multiplier, NEW.input_bound, NEW.output_bound, NEW.hold_amount, NEW.tier, NEW.source, NEW.endpoint, NEW.api_key_id, NEW.hold_input, NEW.hold_output)
       IS DISTINCT FROM
     (OLD.id, OLD.user_id, OLD.model, OLD.price_version, OLD.multiplier, OLD.input_bound, OLD.output_bound, OLD.hold_amount, OLD.tier, OLD.source, OLD.endpoint, OLD.api_key_id, OLD.hold_input, OLD.hold_output)
  THEN RAISE EXCEPTION 'invalid billing reservation transition'; END IF;
  RETURN NEW;
END $$;

-- 3. API keys: names, last use, model allowlist, per-tier token caps.
ALTER TABLE api_key
  ADD COLUMN name text CHECK (name IS NULL OR length(name) BETWEEN 1 AND 60),
  ADD COLUMN last_used_at timestamptz,
  ADD COLUMN allowed_models jsonb CHECK (allowed_models IS NULL OR jsonb_typeof(allowed_models) = 'array');
CREATE UNIQUE INDEX api_key_user_name ON api_key (user_id, lower(name)) WHERE name IS NOT NULL;

CREATE TABLE api_key_limit (
  key_id text NOT NULL REFERENCES api_key (id) ON DELETE CASCADE,
  tier text NOT NULL CHECK (tier IN ('regular', 'premium', 'unrestricted')),
  tokens bigint NOT NULL CHECK (tokens > 0),
  period text NOT NULL CHECK (period IN ('daily', 'weekly', 'monthly', 'lifetime')),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (key_id, tier)
);

-- 4. Tier settings.
ALTER TABLE upstream_tier
  ADD COLUMN default_output_hold integer NOT NULL DEFAULT 1024 CHECK (default_output_hold > 0),
  ADD COLUMN timeout_first_token_ms integer NOT NULL DEFAULT 120000 CHECK (timeout_first_token_ms BETWEEN 1000 AND 900000),
  ADD COLUMN timeout_idle_ms integer NOT NULL DEFAULT 90000 CHECK (timeout_idle_ms BETWEEN 1000 AND 900000),
  ADD COLUMN timeout_total_ms integer NOT NULL DEFAULT 900000 CHECK (timeout_total_ms BETWEEN 1000 AND 3600000),
  ADD COLUMN trusted_private_http boolean NOT NULL DEFAULT false,
  ADD COLUMN capabilities jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(capabilities) = 'object');

-- 5. Passive health, owner alerts, Responses API ownership.
CREATE TABLE model_health (
  model text PRIMARY KEY,
  tier text NOT NULL CHECK (tier IN ('regular', 'premium', 'unrestricted')),
  consecutive_failures integer NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  last_error text,
  last_failure_at timestamptz,
  last_success_at timestamptz,
  degraded_since timestamptz,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE owner_alert (
  id text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('model_degraded', 'upstream_unreachable', 'payment_waiting', 'negative_balance', 'overage_spike', 'test_failed')),
  dedupe_key text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(payload) = 'object'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  acknowledged_at timestamptz,
  telegram_sent_at timestamptz,
  telegram_attempts integer NOT NULL DEFAULT 0 CHECK (telegram_attempts >= 0)
);
CREATE UNIQUE INDEX owner_alert_open_dedupe ON owner_alert (kind, dedupe_key) WHERE acknowledged_at IS NULL;
CREATE INDEX owner_alert_recent ON owner_alert (created_at DESC, id DESC);

CREATE TABLE responses_owner (
  response_id text PRIMARY KEY,
  user_id text NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
  api_key_id text REFERENCES api_key (id),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX responses_owner_user ON responses_owner (user_id, created_at DESC);
