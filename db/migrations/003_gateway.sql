-- Reservations provide the durable call record. Indexes support scoped history
-- and startup recovery of holds left by a previous gateway owner.
ALTER TABLE billing_reservation ADD COLUMN created_at timestamptz NOT NULL DEFAULT clock_timestamp();
ALTER TABLE billing_reservation ADD COLUMN outcome text CHECK (outcome IN ('completed', 'interrupted', 'failed', 'recovered'));
CREATE INDEX gateway_history_account ON billing_reservation (user_id, created_at DESC, id DESC);
CREATE INDEX gateway_recovery_holds ON billing_reservation (id) WHERE status = 'held';

-- A row lock serializes billing operations against owner replacement.
CREATE TABLE gateway_fence (singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton), generation bigint NOT NULL);
INSERT INTO gateway_fence (singleton, generation) VALUES (true, 0);
