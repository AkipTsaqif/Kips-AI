CREATE TABLE model_overhead (
  model text PRIMARY KEY,
  input_overhead_tokens integer NOT NULL DEFAULT 0 CHECK (input_overhead_tokens >= 0 AND input_overhead_tokens <= 1000000),
  stream_input_overhead_tokens integer NOT NULL DEFAULT 0 CHECK (stream_input_overhead_tokens >= 0 AND stream_input_overhead_tokens <= 1000000),
  source text NOT NULL CHECK (source IN ('measured', 'manual')),
  measured_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_by text REFERENCES "user"(id)
);
