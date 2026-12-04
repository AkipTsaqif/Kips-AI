ALTER TABLE owner_alert DROP CONSTRAINT owner_alert_kind_check;
ALTER TABLE owner_alert ADD CONSTRAINT owner_alert_kind_check CHECK (kind IN ('model_degraded', 'upstream_unreachable', 'payment_waiting', 'negative_balance', 'overage_spike', 'test_failed', 'payment_fee_shortfall'));
ALTER TABLE payment_order DROP CONSTRAINT payment_order_status_check;
ALTER TABLE payment_order DROP CONSTRAINT payment_order_check;
ALTER TABLE payment_order ADD CONSTRAINT payment_order_status_check CHECK (status IN ('pending', 'paid', 'failed', 'expired'));
ALTER TABLE payment_order ADD CONSTRAINT payment_order_check CHECK ((status IN ('pending', 'failed', 'expired') AND ledger_id IS NULL) OR (status = 'paid' AND ledger_id IS NOT NULL));
