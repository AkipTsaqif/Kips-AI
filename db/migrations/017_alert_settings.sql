CREATE TABLE owner_alert_setting (
  version bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  overage_spike_tokens bigint NOT NULL CHECK (overage_spike_tokens >= 0),
  overage_alerts_enabled boolean NOT NULL DEFAULT true,
  negative_balance_alerts_enabled boolean NOT NULL DEFAULT true,
  owner_id text NOT NULL REFERENCES "user"(id),
  effective_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE FUNCTION owner_alert_setting_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'owner_alert_setting is append-only';
END;
$$;
CREATE TRIGGER owner_alert_setting_immutable BEFORE UPDATE OR DELETE ON owner_alert_setting
  FOR EACH ROW EXECUTE FUNCTION owner_alert_setting_append_only();
