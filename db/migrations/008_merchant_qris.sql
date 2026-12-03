CREATE TABLE payment_merchant_qris (
  version bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  payload text NOT NULL,
  merchant_name text NOT NULL,
  owner_id text NOT NULL REFERENCES "user"(id),
  effective_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE FUNCTION payment_merchant_qris_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'payment_merchant_qris is append-only';
END;
$$;
CREATE TRIGGER payment_merchant_qris_immutable BEFORE UPDATE OR DELETE ON payment_merchant_qris
  FOR EACH ROW EXECUTE FUNCTION payment_merchant_qris_append_only();
