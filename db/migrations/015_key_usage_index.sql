CREATE INDEX IF NOT EXISTS billing_reservation_key_tier_time ON billing_reservation (api_key_id, tier, created_at) WHERE api_key_id IS NOT NULL;
