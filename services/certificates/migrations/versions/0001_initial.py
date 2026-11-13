"""schema inicial do serviço de certificados

Revision ID: 0001
Revises:
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "0001"
down_revision = None
branch_labels = None
depends_on = None

TZ = sa.DateTime(timezone=True)


def upgrade() -> None:
    op.create_table(
        "certificates",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("code", sa.String(32), nullable=False),
        sa.Column("participant_id", sa.Uuid(), nullable=False),
        sa.Column("participant_name", sa.String(200), nullable=False),
        sa.Column("target_id", sa.Uuid(), nullable=False),
        sa.Column("target_kind", sa.String(16), nullable=False),
        sa.Column("event_id", sa.Uuid(), nullable=False),
        sa.Column("organization_id", sa.Uuid(), nullable=False),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("event_title", sa.String(200)),
        sa.Column("target_ended_at", TZ, nullable=False),
        sa.Column("issued_by", sa.Uuid(), nullable=False),
        sa.Column("issued_at", TZ, server_default=sa.func.now(), nullable=False),
        sa.Column("image_sha256", sa.String(64), nullable=False),
        sa.Column("image_png", sa.LargeBinary(), nullable=False),
        sa.UniqueConstraint("participant_id", "target_id", name="uq_certificates_participant_target"),
        sa.UniqueConstraint("code", name="uq_certificates_code"),
        sa.CheckConstraint("target_kind IN ('event', 'activity')", name="ck_certificates_target_kind"),
    )
    op.create_index("idx_certificates_organization_id", "certificates", ["organization_id"])
    op.create_index("idx_certificates_participant_id", "certificates", ["participant_id"])

    op.create_table(
        "catalog_targets",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("kind", sa.String(16), nullable=False),
        sa.Column("event_id", sa.Uuid(), nullable=False),
        sa.Column("organization_id", sa.Uuid(), nullable=False),
        sa.Column("title", sa.String(200), nullable=False),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("event_status", sa.String(20)),
        sa.Column("starts_at", TZ, nullable=False),
        sa.Column("ends_at", TZ, nullable=False),
        sa.Column("source_updated_at", TZ, nullable=False),
    )
    op.create_index("idx_catalog_targets_event_id", "catalog_targets", ["event_id"])

    op.create_table(
        "attendances",
        sa.Column("participant_id", sa.Uuid(), primary_key=True),
        sa.Column("target_id", sa.Uuid(), primary_key=True),
        sa.Column("checked_in_at", TZ, nullable=False),
    )

    op.create_table(
        "registrations",
        sa.Column("id", sa.Uuid(), primary_key=True),
        sa.Column("participant_id", sa.Uuid(), nullable=False),
        sa.Column("target_id", sa.Uuid(), nullable=False),
        sa.Column("status", sa.String(20), nullable=False),
        sa.Column("source_occurred_at", TZ, nullable=False),
    )
    op.create_index("idx_registrations_participant_id_target_id", "registrations",
                    ["participant_id", "target_id"])

    op.create_table(
        "outbox_events",
        sa.Column("id", sa.BigInteger(), primary_key=True, autoincrement=True),
        sa.Column("event_id", sa.Uuid(), nullable=False, unique=True),
        sa.Column("aggregate_id", sa.Uuid(), nullable=False),
        sa.Column("event_type", sa.String(100), nullable=False),
        sa.Column("envelope", postgresql.JSONB(), nullable=False),
        sa.Column("created_at", TZ, server_default=sa.func.now(), nullable=False),
        sa.Column("published_at", TZ),
    )
    op.create_index("idx_outbox_events_pending", "outbox_events", ["id"],
                    postgresql_where=sa.text("published_at IS NULL"))

    op.create_table(
        "processed_events",
        sa.Column("event_id", sa.Uuid(), primary_key=True),
        sa.Column("processed_at", TZ, server_default=sa.func.now(), nullable=False),
    )


def downgrade() -> None:
    for table in ("processed_events", "outbox_events", "registrations", "attendances",
                  "catalog_targets", "certificates"):
        op.drop_table(table)
