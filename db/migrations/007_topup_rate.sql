CREATE TABLE payment_topup_rate (
  version bigserial PRIMARY KEY,
  idr_per_million_tokens bigint NOT NULL CHECK (idr_per_million_tokens > 0 AND idr_per_million_tokens <= 1000000000),
  owner_id text NOT NULL REFERENCES "user"(id),
  effective_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE FUNCTION payment_topup_rate_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'payment_topup_rate is append-only';
END;
$$;
CREATE TRIGGER payment_topup_rate_immutable BEFORE UPDATE OR DELETE ON payment_topup_rate
  FOR EACH ROW EXECUTE FUNCTION payment_topup_rate_append_only();
ALTER TABLE payment_quote ADD COLUMN topup_rate_version bigint REFERENCES payment_topup_rate(version);
