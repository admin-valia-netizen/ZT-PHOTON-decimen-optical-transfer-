ALTER TABLE photon_private.plans
  DROP CONSTRAINT plans_price_minor_check,
  ADD CONSTRAINT plans_price_minor_check
  CHECK (price_minor > 0 OR (price_minor = 0 AND NOT enabled AND kind = 'permanent' AND duration_days IS NULL));
