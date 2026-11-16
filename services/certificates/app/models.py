"""Modelos persistidos. O banco `certificates` pertence só a este serviço (database per service)."""
import enum
import uuid
from datetime import datetime

from sqlalchemy import (
    BigInteger, CheckConstraint, DateTime, Index, LargeBinary, String, UniqueConstraint, Uuid, func, text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    pass


class TargetKind(str, enum.Enum):
    EVENT = "event"
    ACTIVITY = "activity"


class Certificate(Base):
    """Certificado emitido. O conteúdo é congelado na emissão (título, nome, data)."""

    __tablename__ = "certificates"
    __table_args__ = (
        UniqueConstraint("participant_id", "target_id", name="uq_certificates_participant_target"),
        UniqueConstraint("code", name="uq_certificates_code"),
        CheckConstraint("target_kind IN ('event', 'activity')", name="ck_certificates_target_kind"),
        Index("idx_certificates_organization_id", "organization_id"),
        Index("idx_certificates_participant_id", "participant_id"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    code: Mapped[str] = mapped_column(String(32))
    participant_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    participant_name: Mapped[str] = mapped_column(String(200))
    target_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    target_kind: Mapped[str] = mapped_column(String(16))
    event_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    organization_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    title: Mapped[str] = mapped_column(String(200))
    event_title: Mapped[str | None] = mapped_column(String(200))
    target_ended_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    issued_by: Mapped[uuid.UUID] = mapped_column(Uuid)
    issued_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    image_sha256: Mapped[str] = mapped_column(String(64))
    # Carregada só quando a imagem é pedida, para listagens não trazerem os bytes.
    image_png: Mapped[bytes] = mapped_column(LargeBinary, deferred=True)


class CatalogTarget(Base):
    """Cópia local de eventos/atividades do Catalog (alimentada por catalog.event.* e catalog.activity.*)."""

    __tablename__ = "catalog_targets"
    __table_args__ = (Index("idx_catalog_targets_event_id", "event_id"),)

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True)
    kind: Mapped[str] = mapped_column(String(16))
    event_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    organization_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    title: Mapped[str] = mapped_column(String(200))
    status: Mapped[str] = mapped_column(String(20))
    # Para atividades: status do evento no momento da mensagem (fallback se o evento não chegou).
    event_status: Mapped[str | None] = mapped_column(String(20))
    starts_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    ends_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    source_updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class UserProfile(Base):
    """Projeção do banco de usuários do Identity, alimentada pelo outbox."""

    __tablename__ = "user_profiles"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True)
    name: Mapped[str] = mapped_column(String(200))
    email: Mapped[str] = mapped_column(String(320))
    source_updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class Attendance(Base):
    """Presença registrada pelo Checkin (attendance.checked_in)."""

    __tablename__ = "attendances"

    participant_id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True)
    target_id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True)
    checked_in_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class RegistrationProjection(Base):
    """Estado das inscrições (registration.confirmed / registration.cancelled)."""

    __tablename__ = "registrations"
    __table_args__ = (Index("idx_registrations_participant_id_target_id", "participant_id", "target_id"),)

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True)
    participant_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    target_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    status: Mapped[str] = mapped_column(String(20))
    source_occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class OutboxEvent(Base):
    __tablename__ = "outbox_events"
    __table_args__ = (
        Index("idx_outbox_events_pending", "id", postgresql_where=text("published_at IS NULL")),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    event_id: Mapped[uuid.UUID] = mapped_column(Uuid, unique=True)
    aggregate_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    event_type: Mapped[str] = mapped_column(String(100))
    envelope: Mapped[dict] = mapped_column(JSONB)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class ProcessedEvent(Base):
    """Inbox de deduplicação: entrega é pelo menos uma vez."""

    __tablename__ = "processed_events"

    event_id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True)
    processed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
