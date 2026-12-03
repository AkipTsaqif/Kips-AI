ALTER TABLE responses_owner
  ADD COLUMN tier text CHECK (tier IN ('regular','premium','unrestricted')),
  ADD COLUMN reservation_id text;
