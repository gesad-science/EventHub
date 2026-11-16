"""Inbox, projections and durable SMTP delivery queue."""
from alembic import op

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE notification_settings (
          id boolean PRIMARY KEY DEFAULT true CHECK (id),
          notify_since timestamptz NOT NULL DEFAULT clock_timestamp()
        );
        INSERT INTO notification_settings DEFAULT VALUES;
        CREATE TABLE profiles (
          id uuid PRIMARY KEY, name text NOT NULL, email text NOT NULL,
          source_updated_at timestamptz NOT NULL
        );
        CREATE TABLE targets (
          id uuid PRIMARY KEY, event_id uuid NOT NULL, title text NOT NULL,
          status text NOT NULL, source_updated_at timestamptz NOT NULL
        );
        CREATE TABLE registrations (
          id uuid PRIMARY KEY, participant_id uuid NOT NULL, target_id uuid NOT NULL,
          event_id uuid NOT NULL, status text NOT NULL, created_at timestamptz,
          source_occurred_at timestamptz NOT NULL
        );
        CREATE INDEX idx_registrations_event ON registrations(event_id, participant_id);
        CREATE TABLE cancellations (
          event_id uuid PRIMARY KEY, message_id uuid NOT NULL, occurred_at timestamptz NOT NULL
        );
        CREATE TABLE processed_events (
          event_id uuid PRIMARY KEY, processed_at timestamptz NOT NULL DEFAULT now()
        );
        CREATE TABLE notifications (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(), dedupe_key text NOT NULL UNIQUE,
          event_id uuid NOT NULL, type text NOT NULL, payload jsonb NOT NULL,
          participant_id uuid, registration_id uuid, target_id uuid,
          created_at timestamptz NOT NULL DEFAULT now(), sent_at timestamptz,
          attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
          next_attempt_at timestamptz NOT NULL DEFAULT now(),
          last_error text, status text NOT NULL DEFAULT 'pending'
            CHECK (status IN ('pending', 'waiting', 'retry', 'sent'))
        );
        CREATE INDEX idx_notifications_pending ON notifications(next_attempt_at, created_at)
          WHERE sent_at IS NULL;
    """)


def downgrade() -> None:
    for table in ("notifications", "processed_events", "cancellations", "registrations",
                  "targets", "profiles", "notification_settings"):
        op.drop_table(table)
