import enum
import uuid
from datetime import datetime
from decimal import Decimal

from sqlalchemy import (
    Boolean, CheckConstraint, DateTime, Enum, ForeignKey, Index, Integer,
    JSON, BigInteger, Numeric, String, Text, Uuid, func, text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.database import Base


class EventStatus(str, enum.Enum):
    DRAFT = "DRAFT"
    PUBLISHED = "PUBLISHED"
    CANCELLED = "CANCELLED"


class Modality(str, enum.Enum):
    PRESENCIAL = "PRESENCIAL"
    ONLINE = "ONLINE"
    HIBRIDO = "HIBRIDO"


class ActivityType(str, enum.Enum):
    PALESTRA = "PALESTRA"
    WORKSHOP = "WORKSHOP"
    MINICURSO = "MINICURSO"
    MESA_REDONDA = "MESA_REDONDA"
    SESSAO_TECNICA = "SESSAO_TECNICA"
    OUTRO = "OUTRO"


class ActivityStatus(str, enum.Enum):
    SCHEDULED = "SCHEDULED"
    CANCELLED = "CANCELLED"


def _enum(e):
    return Enum(e, native_enum=False, length=20)


class OutboxEvent(Base):
    __tablename__ = "outbox_events"
    __table_args__ = (
        Index("ix_outbox_pending_aggregate", "aggregate_type", "aggregate_id", "id",
              postgresql_where=text("published_at IS NULL")),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    event_id: Mapped[uuid.UUID] = mapped_column(Uuid, unique=True)
    aggregate_type: Mapped[str] = mapped_column(String(32))
    aggregate_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    event_type: Mapped[str] = mapped_column(String(100))
    envelope: Mapped[dict] = mapped_column(JSON)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class Event(Base):
    __tablename__ = "events"
    __table_args__ = (
        CheckConstraint("ends_at > starts_at", name="ck_event_period"),
        CheckConstraint("seats_taken >= 0 AND seats_reserved >= 0", name="ck_event_seats_non_negative"),
        CheckConstraint("capacity IS NULL OR (capacity >= 1 AND seats_taken + seats_reserved <= capacity)", name="ck_event_capacity"),
        CheckConstraint("price >= 0", name="ck_event_price"),
        Index("ix_events_status_starts", "status", "starts_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    # Referência lógica ao serviço de Organizações/Identidade (sem FK entre bancos)
    organization_id: Mapped[uuid.UUID] = mapped_column(Uuid, index=True)
    title: Mapped[str] = mapped_column(String(200))
    slug: Mapped[str] = mapped_column(String(220), unique=True)
    summary: Mapped[str | None] = mapped_column(String(300))
    description: Mapped[str | None] = mapped_column(Text)
    status: Mapped[EventStatus] = mapped_column(_enum(EventStatus), default=EventStatus.DRAFT)
    modality: Mapped[Modality] = mapped_column(_enum(Modality), default=Modality.PRESENCIAL)
    venue: Mapped[str | None] = mapped_column(String(200))
    city: Mapped[str | None] = mapped_column(String(100), index=True)
    online_url: Mapped[str | None] = mapped_column(String(500))
    banner_url: Mapped[str | None] = mapped_column(String(500))
    website_url: Mapped[str | None] = mapped_column(String(500))
    contact_email: Mapped[str | None] = mapped_column(String(200))
    capacity: Mapped[int | None] = mapped_column(Integer)
    seats_taken: Mapped[int] = mapped_column(Integer, default=0)
    seats_reserved: Mapped[int] = mapped_column(Integer, default=0)
    seats_revision: Mapped[int] = mapped_column(Integer, default=-1)
    price: Mapped[Decimal] = mapped_column(Numeric(10, 2), default=Decimal("0"))
    waitlist_enabled: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    starts_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    ends_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    published_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    cancellation_reason: Mapped[str | None] = mapped_column(String(500))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )

    activities: Mapped[list["Activity"]] = relationship(
        back_populates="event", cascade="all, delete-orphan", order_by="Activity.starts_at"
    )


class Activity(Base):
    __tablename__ = "activities"
    __table_args__ = (
        CheckConstraint("ends_at > starts_at", name="ck_activity_period"),
        CheckConstraint("seats_taken >= 0", name="ck_seats_non_negative"),
        CheckConstraint("capacity IS NULL OR seats_taken <= capacity", name="ck_seats_within_capacity"),
        CheckConstraint("seats_reserved >= 0 AND (capacity IS NULL OR "
                        "(capacity >= 1 AND seats_taken + seats_reserved <= capacity))",
                        name="ck_activity_registration_seats"),
        Index("ix_activities_event_starts", "event_id", "starts_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    event_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("events.id", ondelete="CASCADE"), index=True)
    title: Mapped[str] = mapped_column(String(200))
    description: Mapped[str | None] = mapped_column(Text)
    type: Mapped[ActivityType] = mapped_column(_enum(ActivityType), default=ActivityType.PALESTRA)
    status: Mapped[ActivityStatus] = mapped_column(_enum(ActivityStatus), default=ActivityStatus.SCHEDULED)
    starts_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    ends_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    location: Mapped[str | None] = mapped_column(String(200))
    # Regras de inscrição
    registration_required: Mapped[bool] = mapped_column(Boolean, default=True)
    waitlist_enabled: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    capacity: Mapped[int | None] = mapped_column(Integer)  # None = ilimitado
    seats_taken: Mapped[int] = mapped_column(Integer, default=0)  # mantido pelo serviço de Inscrições
    seats_reserved: Mapped[int] = mapped_column(Integer, default=0)
    seats_revision: Mapped[int] = mapped_column(Integer, default=-1)
    registration_opens_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    registration_closes_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    price: Mapped[Decimal] = mapped_column(Numeric(10, 2), default=Decimal("0"))
    currency: Mapped[str] = mapped_column(String(3), default="BRL")
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )

    event: Mapped[Event] = relationship(back_populates="activities")
    responsibles: Mapped[list["ActivityResponsible"]] = relationship(
        back_populates="activity", cascade="all, delete-orphan", lazy="selectin"
    )


class ActivityResponsible(Base):
    __tablename__ = "activity_responsibles"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    activity_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("activities.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(200))
    email: Mapped[str | None] = mapped_column(String(200))
    role: Mapped[str] = mapped_column(String(50), default="Palestrante")
    institution: Mapped[str | None] = mapped_column(String(200))

    activity: Mapped[Activity] = relationship(back_populates="responsibles")
