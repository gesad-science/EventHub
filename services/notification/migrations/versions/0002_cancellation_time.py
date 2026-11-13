"""Distinguish cancellation actions from status snapshots replayed on boot."""
from alembic import op

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("ALTER TABLE registrations ADD COLUMN cancelled_at timestamptz")


def downgrade() -> None:
    op.drop_column("registrations", "cancelled_at")
