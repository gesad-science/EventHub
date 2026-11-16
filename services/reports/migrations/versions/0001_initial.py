"""Projeções locais dos indicadores por organização."""
from alembic import op

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE targets (
          id uuid PRIMARY KEY, event_id uuid NOT NULL, organization_id uuid NOT NULL,
          kind text NOT NULL CHECK (kind IN ('event', 'activity')),
          title text NOT NULL, status text NOT NULL, starts_at timestamptz NOT NULL,
          ends_at timestamptz NOT NULL, source_updated_at timestamptz NOT NULL
        );
        CREATE INDEX idx_targets_organization ON targets (organization_id, kind);
        CREATE TABLE seats (
          target_id uuid PRIMARY KEY, capacity integer CHECK (capacity > 0),
          occupied integer NOT NULL CHECK (occupied >= 0),
          reserved integer NOT NULL CHECK (reserved >= 0), revision bigint NOT NULL,
          source_occurred_at timestamptz NOT NULL,
          CHECK (capacity IS NULL OR occupied + reserved <= capacity)
        );
        CREATE TABLE registrations (
          id uuid PRIMARY KEY, participant_id uuid NOT NULL, target_id uuid NOT NULL,
          event_id uuid NOT NULL, kind text NOT NULL, status text NOT NULL,
          created_at timestamptz, source_occurred_at timestamptz NOT NULL
        );
        CREATE INDEX idx_registrations_target ON registrations (target_id, status);
        CREATE INDEX idx_registrations_created ON registrations (created_at);
        CREATE TABLE attendances (
          participant_id uuid NOT NULL, target_id uuid NOT NULL,
          checked_in_at timestamptz NOT NULL, PRIMARY KEY (participant_id, target_id)
        );
        CREATE TABLE payment_orders (
          registration_id uuid PRIMARY KEY, amount numeric(14,2) NOT NULL CHECK (amount > 0)
        );
        CREATE TABLE payments (
          id uuid PRIMARY KEY, registration_id uuid NOT NULL, amount numeric(14,2) NOT NULL CHECK (amount > 0),
          status text NOT NULL CHECK (status IN ('confirmed', 'declined', 'refunded')),
          source_occurred_at timestamptz NOT NULL
        );
        CREATE INDEX idx_payments_registration ON payments (registration_id);
        CREATE TABLE processed_events (
          event_id uuid PRIMARY KEY, processed_at timestamptz NOT NULL DEFAULT now()
        );
    """)


def downgrade() -> None:
    for table in ("processed_events", "payments", "payment_orders", "attendances",
                  "registrations", "seats", "targets"):
        op.drop_table(table)
