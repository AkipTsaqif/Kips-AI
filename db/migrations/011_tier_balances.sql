CREATE TABLE customer_tier_balance (
  user_id text NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
  tier text NOT NULL CHECK (tier IN ('regular', 'premium', 'unrestricted')),
  credits bigint NOT NULL DEFAULT 0 CHECK (credits >= 0),
  PRIMARY KEY (user_id, tier)
);
INSERT INTO customer_tier_balance (user_id, tier, credits)
SELECT id, 'regular', COALESCE(customer_balance.credits, 0) FROM "user" LEFT JOIN customer_balance ON customer_balance.user_id = "user".id;
INSERT INTO customer_tier_balance (user_id, tier)
SELECT id, tier FROM "user" CROSS JOIN (VALUES ('premium'), ('unrestricted')) AS tiers(tier);
CREATE OR REPLACE FUNCTION initialize_customer_balance() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO customer_balance (user_id) VALUES (NEW.id);
  INSERT INTO customer_tier_balance (user_id, tier)
    VALUES (NEW.id, 'regular'), (NEW.id, 'premium'), (NEW.id, 'unrestricted');
  RETURN NEW;
END $$;
ALTER TABLE billing_reservation ADD COLUMN tier text NOT NULL DEFAULT 'regular' CHECK (tier IN ('regular', 'premium', 'unrestricted'));
ALTER TABLE billing_ledger ADD COLUMN tier text NOT NULL DEFAULT 'regular' CHECK (tier IN ('regular', 'premium', 'unrestricted'));
ALTER TABLE payment_quote ADD COLUMN tier text NOT NULL DEFAULT 'regular' CHECK (tier IN ('regular', 'premium', 'unrestricted'));
ALTER TABLE payment_order ADD COLUMN tier text NOT NULL DEFAULT 'regular' CHECK (tier IN ('regular', 'premium', 'unrestricted'));
ALTER TABLE payment_topup_rate ADD COLUMN tier text NOT NULL DEFAULT 'regular' CHECK (tier IN ('regular', 'premium', 'unrestricted'));
CREATE OR REPLACE FUNCTION billing_reservation_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'billing reservations cannot be deleted'; END IF;
  IF OLD.status <> 'held' OR NEW.status NOT IN ('settled', 'released') OR
     (NEW.id, NEW.user_id, NEW.model, NEW.price_version, NEW.multiplier, NEW.input_bound, NEW.output_bound, NEW.hold_amount, NEW.tier)
       IS DISTINCT FROM
     (OLD.id, OLD.user_id, OLD.model, OLD.price_version, OLD.multiplier, OLD.input_bound, OLD.output_bound, OLD.hold_amount, OLD.tier)
  THEN RAISE EXCEPTION 'invalid billing reservation transition'; END IF;
  RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION payment_order_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'payment orders cannot be deleted'; END IF;
  IF OLD.status <> 'pending' OR NEW.status <> 'paid' OR
    (NEW.id, NEW.user_id, NEW.provider, NEW.amount_idr, NEW.credits, NEW.currency, NEW.created_at, NEW.quote_id, NEW.expires_at, NEW.qris_payload, NEW.unique_code_idr, NEW.tier)
    IS DISTINCT FROM (OLD.id, OLD.user_id, OLD.provider, OLD.amount_idr, OLD.credits, OLD.currency, OLD.created_at, OLD.quote_id, OLD.expires_at, OLD.qris_payload, OLD.unique_code_idr, OLD.tier)
  THEN RAISE EXCEPTION 'invalid payment order transition'; END IF;
  RETURN NEW;
END $$;

