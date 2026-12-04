CREATE OR REPLACE FUNCTION payment_order_transition() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'payment orders cannot be deleted'; END IF;
  IF OLD.status <> 'pending' OR
    NOT (NEW.status = 'paid' OR (OLD.provider = 'sumopod' AND NEW.status IN ('failed', 'expired'))) OR
    (NEW.id, NEW.user_id, NEW.provider, NEW.amount_idr, NEW.credits, NEW.currency, NEW.created_at, NEW.quote_id, NEW.expires_at, NEW.qris_payload, NEW.unique_code_idr, NEW.tier, NEW.base_amount_idr, NEW.surcharge_idr, NEW.provider_payment_id, NEW.provider_link_url)
    IS DISTINCT FROM (OLD.id, OLD.user_id, OLD.provider, OLD.amount_idr, OLD.credits, OLD.currency, OLD.created_at, OLD.quote_id, OLD.expires_at, OLD.qris_payload, OLD.unique_code_idr, OLD.tier, OLD.base_amount_idr, OLD.surcharge_idr, OLD.provider_payment_id, OLD.provider_link_url)
  THEN RAISE EXCEPTION 'invalid payment order transition'; END IF;
  RETURN NEW;
END $$;
