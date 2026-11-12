CREATE TABLE snapshots (
  id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('event', 'activity')),
  event_id uuid NOT NULL,
  org_id uuid NOT NULL,
  title text NOT NULL,
  price numeric(10,2) NOT NULL CHECK (price >= 0),
  capacity integer CHECK (capacity > 0),
  occupied integer NOT NULL DEFAULT 0 CHECK (occupied >= 0),
  reserved integer NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  version integer NOT NULL DEFAULT 0,
  status text NOT NULL,
  ends_at timestamptz NOT NULL,
  registration_status text NOT NULL DEFAULT 'OPEN',
  opens_at timestamptz,
  closes_at timestamptz,
  source_updated_at timestamptz NOT NULL,
  CHECK (capacity IS NULL OR occupied + reserved <= capacity)
);
CREATE TABLE registrations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  target_id uuid NOT NULL REFERENCES snapshots(id),
  event_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('event', 'activity')),
  status text NOT NULL CHECK (status IN ('confirmed', 'pending_payment', 'cancelled', 'expired', 'declined')),
  price numeric(10,2) NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  checked_in boolean NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX uq_active_registration ON registrations(user_id, target_id)
  WHERE status IN ('confirmed', 'pending_payment');
CREATE INDEX ix_registration_expiry ON registrations(expires_at) WHERE status = 'pending_payment';
CREATE TABLE idempotency_keys (
  user_id uuid NOT NULL,
  key text NOT NULL,
  target_id uuid NOT NULL,
  registration_id uuid NOT NULL REFERENCES registrations(id),
  PRIMARY KEY (user_id, key)
);
CREATE TABLE processed_events (event_id uuid PRIMARY KEY);
CREATE TABLE outbox_events (
  id bigserial PRIMARY KEY,
  event_id uuid NOT NULL UNIQUE,
  type text NOT NULL,
  envelope jsonb NOT NULL,
  published_at timestamptz
);
