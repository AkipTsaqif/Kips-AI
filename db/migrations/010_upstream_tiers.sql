-- Owner-configured OmniRoute upstreams, one per customer tier. Each tier uses its
-- own OmniRoute API key, so the key's model permissions decide the tier's models.
-- The key is stored encrypted (AES-256-GCM, server-side secret); it is never
-- returned to a browser. Only the regular tier is wired to customers for now.
CREATE TABLE upstream_tier (
  tier text PRIMARY KEY CHECK (tier IN ('regular', 'premium', 'unrestricted')),
  base_url text NOT NULL CHECK (length(base_url) BETWEEN 1 AND 512),
  api_key_ciphertext text NOT NULL,
  api_key_last4 text NOT NULL CHECK (length(api_key_last4) <= 4),
  allow_insecure_http boolean NOT NULL DEFAULT false,
  input_bound integer NOT NULL CHECK (input_bound > 0),
  output_bound integer NOT NULL CHECK (output_bound > 0),
  -- Last successful GET /v1/models result, as a JSON array of model ids.
  models jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(models) = 'array'),
  models_refreshed_at timestamptz,
  last_error text,
  last_checked_at timestamptz,
  owner_id text NOT NULL REFERENCES "user"(id),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
