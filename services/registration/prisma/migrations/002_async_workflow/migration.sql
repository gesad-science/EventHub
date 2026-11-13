ALTER TABLE snapshots ADD COLUMN waitlist_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE snapshots ADD COLUMN starts_at timestamptz;
UPDATE snapshots SET starts_at = ends_at WHERE starts_at IS NULL;
ALTER TABLE snapshots ALTER COLUMN starts_at SET NOT NULL;
ALTER TABLE registrations ADD COLUMN request_id uuid;
ALTER TABLE registrations ADD COLUMN payment_id uuid;
ALTER TABLE registrations ADD COLUMN payment_accepted_at timestamptz;
ALTER TABLE registrations ADD COLUMN queue_order bigserial;
ALTER TABLE registrations DROP CONSTRAINT registrations_status_check;
ALTER TABLE registrations ADD CONSTRAINT registrations_status_check
  CHECK (status IN ('confirmed', 'pending_catalog', 'pending_payment', 'waitlisted', 'cancelled', 'expired', 'declined'));
DROP INDEX uq_active_registration;
CREATE UNIQUE INDEX uq_active_registration ON registrations(user_id, target_id)
  WHERE status IN ('confirmed', 'pending_catalog', 'pending_payment', 'waitlisted');
CREATE INDEX ix_registration_waitlist ON registrations(target_id, queue_order) WHERE status = 'waitlisted';
CREATE TABLE payment_results (
  payment_id uuid PRIMARY KEY,
  registration_id uuid NOT NULL REFERENCES registrations(id),
  outcome text NOT NULL CHECK (outcome IN ('confirmed', 'declined'))
);
