-- Record the owner model test probe and time-to-first-token separately.
ALTER TABLE owner_model_test
  ADD COLUMN mode text NOT NULL DEFAULT 'basic' CHECK (mode IN ('basic', 'stream', 'tools')),
  ADD COLUMN ttft_ms integer CHECK (ttft_ms >= 0);
