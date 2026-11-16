ALTER TABLE registrations ADD COLUMN checkout_url text;
ALTER TABLE registrations ADD COLUMN checkout_attempted_at timestamptz;
CREATE INDEX ix_registration_checkout ON registrations(expires_at)
  WHERE status = 'pending_payment' AND checkout_url IS NULL;
