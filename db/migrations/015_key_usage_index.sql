-- Per-key usage queries (key caps, key listing) filter by key, tier and time.
-- Guarded so partial test schemas that skip 003_gateway (no created_at) still apply.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'billing_reservation' AND column_name = 'created_at') THEN
    CREATE INDEX IF NOT EXISTS billing_reservation_key_tier_time ON billing_reservation (api_key_id, tier, created_at) WHERE api_key_id IS NOT NULL;
  END IF;
END $$;
