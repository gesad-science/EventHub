"""Certificados emitidos e removidos, com tombstone para entregas fora de ordem."""
from alembic import op

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
        CREATE TABLE certificates (
          id uuid PRIMARY KEY, participant_id uuid NOT NULL, target_id uuid NOT NULL,
          organization_id uuid NOT NULL, issued_at timestamptz NOT NULL,
          deleted boolean NOT NULL, source_occurred_at timestamptz NOT NULL
        );
        CREATE INDEX idx_certificates_organization ON certificates (organization_id) WHERE NOT deleted;
        CREATE INDEX idx_certificates_target ON certificates (target_id) WHERE NOT deleted;
    """)


def downgrade() -> None:
    op.drop_table("certificates")
