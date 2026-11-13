import uuid
from datetime import datetime, timezone
from decimal import Decimal
from typing import Generic, TypeVar

from pydantic import (
    AwareDatetime, BaseModel, ConfigDict, EmailStr, Field, computed_field, model_validator,
)

from app.utils import aware
from app.models import ActivityStatus, ActivityType, EventStatus, Modality

T = TypeVar("T")


class ORM(BaseModel):
    model_config = ConfigDict(from_attributes=True)


# ---------- Eventos ----------
class EventCreate(BaseModel):
    waitlist_enabled: bool = False
    title: str = Field(min_length=3, max_length=200)
    summary: str | None = Field(None, max_length=300)
    description: str | None = None
    modality: Modality = Modality.PRESENCIAL
    venue: str | None = Field(None, max_length=200)
    city: str | None = Field(None, max_length=100)
    online_url: str | None = Field(None, max_length=500)
    banner_url: str | None = Field(None, max_length=500)
    website_url: str | None = Field(None, max_length=500)
    contact_email: EmailStr | None = None
    starts_at: AwareDatetime
    ends_at: AwareDatetime
    capacity: int | None = Field(None, ge=1)
    seats_taken: int = Field(0, ge=0)
    price: Decimal = Field(Decimal("0"), ge=0, max_digits=10, decimal_places=2)

    @model_validator(mode="after")
    def validate_capacity(self):
        if self.capacity is not None and self.seats_taken > self.capacity:
            raise ValueError("seats_taken não pode exceder capacity")
        return self


class EventUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    waitlist_enabled: bool | None = None
    title: str | None = Field(None, min_length=3, max_length=200)
    summary: str | None = Field(None, max_length=300)
    description: str | None = None
    modality: Modality | None = None
    venue: str | None = Field(None, max_length=200)
    city: str | None = Field(None, max_length=100)
    online_url: str | None = Field(None, max_length=500)
    banner_url: str | None = Field(None, max_length=500)
    website_url: str | None = Field(None, max_length=500)
    contact_email: EmailStr | None = None
    starts_at: AwareDatetime | None = None
    ends_at: AwareDatetime | None = None
    price: Decimal | None = Field(None, ge=0, max_digits=10, decimal_places=2)


class EventCancel(BaseModel):
    reason: str = Field(min_length=3, max_length=500)


class EventOut(ORM):
    waitlist_enabled: bool
    id: uuid.UUID
    organization_id: uuid.UUID
    title: str
    slug: str
    summary: str | None
    description: str | None
    status: EventStatus
    modality: Modality
    venue: str | None
    city: str | None
    online_url: str | None
    banner_url: str | None
    website_url: str | None
    contact_email: str | None
    starts_at: datetime
    ends_at: datetime
    published_at: datetime | None
    cancelled_at: datetime | None
    cancellation_reason: str | None
    created_at: datetime
    updated_at: datetime
    capacity: int | None
    seats_taken: int
    seats_reserved: int
    price: Decimal

    @computed_field
    @property
    def seats_available(self) -> int | None:
        return None if self.capacity is None else self.capacity - self.seats_taken - self.seats_reserved


class PublicEventOut(ORM):
    waitlist_enabled: bool
    """Visão pública: sem dados internos de gestão."""
    id: uuid.UUID
    organization_id: uuid.UUID
    title: str
    slug: str
    summary: str | None
    description: str | None
    modality: Modality
    venue: str | None
    city: str | None
    online_url: str | None
    banner_url: str | None
    website_url: str | None
    contact_email: str | None
    starts_at: datetime
    ends_at: datetime
    capacity: int | None
    seats_taken: int
    seats_reserved: int
    price: Decimal

    @computed_field
    @property
    def seats_available(self) -> int | None:
        return None if self.capacity is None else self.capacity - self.seats_taken - self.seats_reserved


# ---------- Atividades ----------
class ResponsibleIn(BaseModel):
    name: str = Field(min_length=2, max_length=200)
    email: EmailStr | None = None
    role: str = Field("Palestrante", max_length=50)
    institution: str | None = Field(None, max_length=200)


class ResponsibleOut(ORM):
    id: uuid.UUID
    name: str
    email: str | None
    role: str
    institution: str | None


class ActivityCreate(BaseModel):
    waitlist_enabled: bool = False
    title: str = Field(min_length=3, max_length=200)
    description: str | None = None
    type: ActivityType = ActivityType.PALESTRA
    starts_at: AwareDatetime
    ends_at: AwareDatetime
    location: str | None = Field(None, max_length=200)
    responsibles: list[ResponsibleIn] = []
    registration_required: bool = True
    capacity: int | None = Field(None, ge=1)
    registration_opens_at: AwareDatetime | None = None
    registration_closes_at: AwareDatetime | None = None
    price: Decimal = Field(Decimal("0"), ge=0, max_digits=10, decimal_places=2)
    currency: str = Field("BRL", min_length=3, max_length=3)


class ActivityUpdate(BaseModel):
    model_config = ConfigDict(extra="forbid")
    waitlist_enabled: bool | None = None
    title: str | None = Field(None, min_length=3, max_length=200)
    description: str | None = None
    type: ActivityType | None = None
    starts_at: AwareDatetime | None = None
    ends_at: AwareDatetime | None = None
    location: str | None = Field(None, max_length=200)
    responsibles: list[ResponsibleIn] | None = None  # se enviado, substitui a lista
    registration_required: bool | None = None
    registration_opens_at: AwareDatetime | None = None
    registration_closes_at: AwareDatetime | None = None
    price: Decimal | None = Field(None, ge=0, max_digits=10, decimal_places=2)
    currency: str | None = Field(None, min_length=3, max_length=3)


class ActivityOut(ORM):
    waitlist_enabled: bool
    id: uuid.UUID
    event_id: uuid.UUID
    title: str
    description: str | None
    type: ActivityType
    status: ActivityStatus
    starts_at: datetime
    ends_at: datetime
    location: str | None
    responsibles: list[ResponsibleOut]
    registration_required: bool
    capacity: int | None
    seats_taken: int
    seats_reserved: int
    updated_at: datetime
    registration_opens_at: datetime | None
    registration_closes_at: datetime | None
    price: Decimal
    currency: str

    @computed_field
    @property
    def seats_available(self) -> int | None:
        return None if self.capacity is None else max(self.capacity - self.seats_taken - self.seats_reserved, 0)

    @computed_field
    @property
    def registration_status(self) -> str:
        now = datetime.now(timezone.utc)
        if self.status == ActivityStatus.CANCELLED:
            return "CANCELLED"
        if not self.registration_required:
            return "NOT_REQUIRED"
        if self.capacity is not None and self.seats_taken + self.seats_reserved >= self.capacity:
            return "SOLD_OUT"
        if self.registration_opens_at and now < aware(self.registration_opens_at):
            return "NOT_OPEN_YET"
        closes = aware(self.registration_closes_at or self.starts_at)
        if now >= closes:
            return "CLOSED"
        return "OPEN"


class Page(BaseModel, Generic[T]):
    items: list[T]
    total: int
    page: int
    size: int
