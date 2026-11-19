import uuid
from datetime import datetime
from decimal import Decimal
from typing import Literal

from pydantic import AliasChoices, AwareDatetime, BaseModel, Field
from sqlalchemy import Connection, Engine, text


class Envelope(BaseModel):
    eventId: uuid.UUID
    type: str
    version: Literal[1]
    occurredAt: AwareDatetime
    payload: dict


class Target(BaseModel):
    id: uuid.UUID
    title: str
    status: str
    starts_at: AwareDatetime
    ends_at: AwareDatetime
    updated_at: AwareDatetime | None = None
    capacity: int | None = Field(default=None, gt=0)
    seats_taken: int = Field(default=0, ge=0)
    seats_reserved: int = Field(default=0, ge=0)
    seats_revision: int = -1


class Seats(BaseModel):
    targetId: uuid.UUID
    capacity: int | None = Field(gt=0)
    occupied: int = Field(ge=0)
    reserved: int = Field(ge=0)
    pendingPayment: int = Field(default=0, ge=0)
    revision: int = Field(ge=0)


class Registration(BaseModel):
    id: uuid.UUID
    participantId: uuid.UUID
    eventId: uuid.UUID
    activityId: uuid.UUID | None = None
    kind: Literal["event", "activity"] | None = None
    status: Literal["pending_catalog", "pending_payment", "confirmed", "cancelled",
                    "expired", "declined", "waitlisted"]
    createdAt: AwareDatetime | None = None


class Attendance(BaseModel):
    participantId: uuid.UUID = Field(validation_alias=AliasChoices("participantId", "userId"))
    targetId: uuid.UUID | None = Field(None, validation_alias=AliasChoices("targetId", "activityId", "eventId"))
    checkedInAt: AwareDatetime | None = None


class PaymentOrder(BaseModel):
    """Valores em centavos, como Registration e Payment publicam; a projeção guarda reais."""
    registrationId: uuid.UUID
    amountCents: int = Field(gt=0, le=100_000_000)
    currency: Literal["BRL"]

    @property
    def amount(self) -> Decimal:
        return Decimal(self.amountCents) / 100


class Payment(PaymentOrder):
    paymentId: uuid.UUID


class Certificate(BaseModel):
    certificateId: uuid.UUID
    participantId: uuid.UUID
    targetId: uuid.UUID
    organizationId: uuid.UUID
    issuedAt: AwareDatetime


REGISTRATION_TYPES = {
    "registration.updated", "registration.created", "registration.confirmed",
    "registration.cancelled", "registration.expired", "registration.declined",
    "registration.waitlisted", "registration.promoted",
}
CATALOG_TYPES = {f"catalog.{kind}.{action}" for kind in ("event", "activity")
                 for action in ("created", "updated", "published", "cancelled", "deleted")}
PAYMENT_TYPES = {"payment.confirmed", "payment.declined", "payment.refunded"}
CERTIFICATE_TYPES = {"certificate.issued", "certificate.deleted"}


def project_seats(db: Connection, target_id: uuid.UUID, capacity: int | None,
                  occupied: int, reserved: int, revision: int, occurred_at: datetime) -> None:
    db.execute(text("""
        INSERT INTO seats VALUES (:id, :capacity, :occupied, :reserved, :revision, :occurred)
        ON CONFLICT (target_id) DO UPDATE SET capacity=excluded.capacity,
          occupied=excluded.occupied, reserved=excluded.reserved, revision=excluded.revision,
          source_occurred_at=excluded.source_occurred_at
        WHERE (seats.revision, seats.source_occurred_at) < (excluded.revision, excluded.source_occurred_at)
    """), dict(id=target_id, capacity=capacity, occupied=occupied, reserved=reserved,
              revision=revision, occurred=occurred_at))


class Projector:
    def __init__(self, engine: Engine):
        self.engine = engine

    def dispatch(self, raw: dict) -> bool:
        event_type = raw.get("type")
        if event_type not in CATALOG_TYPES | REGISTRATION_TYPES | PAYMENT_TYPES | CERTIFICATE_TYPES | {
            "registration.seats.changed", "registration.payment.requested", "attendance.checked_in",
        }:
            return False
        envelope = Envelope.model_validate(raw)
        with self.engine.begin() as db:
            claimed = db.execute(text("""
                INSERT INTO processed_events(event_id) VALUES (:id)
                ON CONFLICT DO NOTHING RETURNING event_id
            """), {"id": envelope.eventId}).first()
            if claimed is None:
                return False
            self._apply(db, envelope)
        return True

    def _apply(self, db: Connection, envelope: Envelope) -> None:
        data, event_type = envelope.payload, envelope.type
        if event_type in CATALOG_TYPES:
            kind = event_type.split(".")[1]
            entity = data[kind]
            target = Target.model_validate(entity)
            event_id = target.id if kind == "event" else uuid.UUID(entity["event_id"])
            org_id = uuid.UUID(entity["organization_id"] if kind == "event" else data["organizationId"])
            db.execute(text("""
                INSERT INTO targets VALUES (:id, :event, :org, :kind, :title, :status, :start, :end, :version)
                ON CONFLICT (id) DO UPDATE SET title=excluded.title, status=excluded.status,
                  starts_at=excluded.starts_at, ends_at=excluded.ends_at,
                  source_updated_at=excluded.source_updated_at
                WHERE targets.source_updated_at <= excluded.source_updated_at
                  AND targets.status NOT IN ('CANCELLED', 'DELETED')
            """), dict(id=target.id, event=event_id, org=org_id, kind=kind, title=target.title,
                       status="DELETED" if event_type.endswith(".deleted") else target.status,
                       start=target.starts_at, end=target.ends_at, version=target.updated_at or envelope.occurredAt))
            project_seats(db, target.id, target.capacity, target.seats_taken,
                          target.seats_reserved, target.seats_revision, envelope.occurredAt)
        elif event_type == "registration.seats.changed":
            seats = Seats.model_validate(data)
            project_seats(db, seats.targetId, seats.capacity, seats.occupied,
                          seats.reserved + seats.pendingPayment, seats.revision, envelope.occurredAt)
        elif event_type in REGISTRATION_TYPES:
            registration = Registration.model_validate(data)
            kind = registration.kind or ("activity" if registration.activityId else "event")
            if kind == "activity" and registration.activityId is None:
                raise ValueError("Inscrição de atividade sem activityId")
            db.execute(text("""
                INSERT INTO registrations VALUES (:id, :person, :target, :event, :kind, :status, :created, :version)
                ON CONFLICT (id) DO UPDATE SET
                  status=CASE WHEN registrations.source_occurred_at <= excluded.source_occurred_at
                    THEN excluded.status ELSE registrations.status END,
                  created_at=coalesce(registrations.created_at, excluded.created_at),
                  source_occurred_at=greatest(registrations.source_occurred_at, excluded.source_occurred_at)
            """), dict(id=registration.id, person=registration.participantId,
                       target=registration.activityId or registration.eventId, event=registration.eventId,
                       kind=kind, status=registration.status,
                       created=registration.createdAt, version=envelope.occurredAt))
        elif event_type == "attendance.checked_in":
            attendance = Attendance.model_validate(data)
            if attendance.targetId is None:
                raise ValueError("Presença sem targetId/activityId/eventId")
            db.execute(text("""
                INSERT INTO attendances VALUES (:person, :target, :checked)
                ON CONFLICT DO NOTHING
            """), dict(person=attendance.participantId, target=attendance.targetId,
                       checked=attendance.checkedInAt or envelope.occurredAt))
        elif event_type == "registration.payment.requested":
            order = PaymentOrder.model_validate(data)
            db.execute(text("""
                INSERT INTO payment_orders VALUES (:registration, :amount)
                ON CONFLICT DO NOTHING
            """), dict(registration=order.registrationId, amount=order.amount))
        elif event_type in CERTIFICATE_TYPES:
            certificate = Certificate.model_validate(data)
            db.execute(text("""
                INSERT INTO certificates
                  (id, participant_id, target_id, organization_id, issued_at, deleted, source_occurred_at)
                VALUES (:id, :person, :target, :org, :issued, :deleted, :version)
                ON CONFLICT (id) DO UPDATE SET
                  deleted=certificates.deleted OR excluded.deleted,
                  source_occurred_at=greatest(certificates.source_occurred_at, excluded.source_occurred_at)
            """), dict(id=certificate.certificateId, person=certificate.participantId,
                       target=certificate.targetId, org=certificate.organizationId,
                       issued=certificate.issuedAt, deleted=event_type == "certificate.deleted",
                       version=envelope.occurredAt))
        else:
            payment = Payment.model_validate(data)
            status = event_type.split(".")[1]
            result = db.execute(text("""
                INSERT INTO payments VALUES (:id, :registration, :amount, :status, :version)
                ON CONFLICT (id) DO UPDATE SET
                  status=CASE WHEN payments.status='refunded' THEN payments.status
                    WHEN excluded.status='refunded' OR payments.source_occurred_at <= excluded.source_occurred_at
                    THEN excluded.status ELSE payments.status END,
                  source_occurred_at=greatest(payments.source_occurred_at, excluded.source_occurred_at)
                WHERE payments.registration_id=excluded.registration_id AND payments.amount=excluded.amount
                RETURNING id
            """), dict(id=payment.paymentId, registration=payment.registrationId, amount=payment.amount,
                       status=status, version=envelope.occurredAt)).first()
            if result is None:
                raise ValueError("paymentId reutilizado com inscrição ou valor diferente")
