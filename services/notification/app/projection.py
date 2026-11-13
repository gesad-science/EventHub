import json
import uuid
from typing import Literal

from pydantic import AliasChoices, AwareDatetime, BaseModel, Field
from sqlalchemy import Connection, Engine, text

from app.mailbox import Mailbox

class Envelope(BaseModel):
    eventId: uuid.UUID
    type: str
    version: Literal[1]
    occurredAt: AwareDatetime
    payload: dict


class Profile(BaseModel):
    id: uuid.UUID
    name: str = Field(min_length=2, max_length=200)
    email: Mailbox
    updatedAt: AwareDatetime


class Target(BaseModel):
    id: uuid.UUID
    title: str = Field(min_length=1)
    status: str
    updated_at: AwareDatetime | None = None


class Registration(BaseModel):
    id: uuid.UUID
    participantId: uuid.UUID
    eventId: uuid.UUID
    activityId: uuid.UUID | None = None
    status: Literal["pending_payment", "pending_catalog", "confirmed", "cancelled",
                    "expired", "declined", "waitlisted"]
    createdAt: AwareDatetime | None = None


class Order(BaseModel):
    """registration.payment.requested: cobrança criada no Payment, aguardando o participante."""
    registrationId: uuid.UUID
    participantId: uuid.UUID
    eventId: uuid.UUID
    targetId: uuid.UUID
    amountCents: int = Field(gt=0, le=100_000_000)
    currency: Literal["BRL"]
    checkoutUrl: str | None = None


class Payment(BaseModel):
    """payment.confirmed/declined/refunded, como o Payment publica (valores em centavos)."""
    registrationId: uuid.UUID
    paymentId: uuid.UUID
    amountCents: int = Field(gt=0, le=100_000_000)
    currency: Literal["BRL"]


class Certificate(BaseModel):
    certificateId: uuid.UUID
    participantId: uuid.UUID
    targetId: uuid.UUID
    title: str
    code: str = Field(min_length=1)


class Attendance(BaseModel):
    participantId: uuid.UUID = Field(validation_alias=AliasChoices("participantId", "userId"))
    targetId: uuid.UUID | None = Field(None, validation_alias=AliasChoices("targetId", "activityId"))
    eventId: uuid.UUID | None = None


REGISTRATION_ACTIONS = {"registration.confirmed", "registration.cancelled", "registration.expired",
                        "registration.declined", "registration.waitlisted", "registration.promoted"}
REGISTRATION_TYPES = REGISTRATION_ACTIONS | {"registration.updated", "registration.created"}
CATALOG_TYPES = {f"catalog.{kind}.{action}" for kind in ("event", "activity")
                 for action in ("created", "updated", "published", "cancelled", "deleted")}
PAYMENT_TYPES = {"payment.confirmed", "payment.declined", "payment.refunded"}
CERTIFICATE_TYPES = {"certificate.issued", "certificate.deleted"}
ROUTING_KEYS = ("identity.user.updated", "catalog.event.*", "catalog.activity.*",
                "registration.#", "payment.#", "certificate.issued", "certificate.deleted",
                "attendance.checked_in")


def enqueue(db: Connection, envelope: Envelope, key: str, participant=None,
            registration=None, target=None, payload: dict | None = None) -> None:
    db.execute(text("""
        INSERT INTO notifications(dedupe_key, event_id, type, payload, participant_id, registration_id, target_id)
        VALUES (:key, :event, :type, CAST(:payload AS jsonb), :participant, :registration, :target)
        ON CONFLICT (dedupe_key) DO NOTHING
    """), dict(key=key, event=envelope.eventId, type=envelope.type,
               payload=json.dumps(payload if payload is not None else envelope.payload),
               participant=participant, registration=registration, target=target))


def fanout_cancellation(db: Connection, event_id: uuid.UUID) -> None:
    # Also runs when a registration arrives after the cancellation message.
    db.execute(text("""
        INSERT INTO notifications(dedupe_key, event_id, type, payload, participant_id, target_id)
        SELECT DISTINCT 'catalog.event.cancelled:' || c.event_id || ':' || r.participant_id,
          c.message_id, 'catalog.event.cancelled', jsonb_build_object('eventId', c.event_id),
          r.participant_id, c.event_id
        FROM cancellations c JOIN registrations r ON r.event_id=c.event_id
        WHERE c.event_id=:event AND (r.created_at IS NULL OR r.created_at<=c.occurred_at)
          AND (r.status IN ('confirmed', 'pending_catalog', 'pending_payment', 'waitlisted')
            OR (r.status='cancelled' AND r.cancelled_at>=c.occurred_at))
        ON CONFLICT (dedupe_key) DO NOTHING
    """), {"event": event_id})


class Projector:
    def __init__(self, engine: Engine):
        self.engine = engine

    def check_database(self) -> None:
        with self.engine.connect() as db:
            db.execute(text("SELECT 1 FROM notification_settings"))

    def dispatch(self, raw: dict) -> bool:
        if not isinstance(raw, dict):
            raise ValueError("Envelope de notificacao deve ser um objeto")
        if raw.get("type") not in CATALOG_TYPES | REGISTRATION_TYPES | PAYMENT_TYPES | CERTIFICATE_TYPES | {
            "identity.user.updated", "registration.payment.requested", "attendance.checked_in",
        }:
            return False
        envelope = Envelope.model_validate(raw)
        with self.engine.begin() as db:
            if db.execute(text("""
                INSERT INTO processed_events(event_id) VALUES (:id)
                ON CONFLICT DO NOTHING RETURNING event_id
            """), {"id": envelope.eventId}).first() is None:
                return False
            notify = envelope.occurredAt >= db.execute(
                text("SELECT notify_since FROM notification_settings")).scalar_one()
            self._apply(db, envelope, notify)
        return True

    def _registration(self, db: Connection, envelope: Envelope, value: Registration) -> None:
        db.execute(text("""
            INSERT INTO registrations(id, participant_id, target_id, event_id, status,
              created_at, source_occurred_at, cancelled_at)
            VALUES (:id, :person, :target, :event, :status, :created, :version, :cancelled)
            ON CONFLICT (id) DO UPDATE SET
              status=CASE WHEN registrations.source_occurred_at<=excluded.source_occurred_at
                THEN excluded.status ELSE registrations.status END,
              created_at=coalesce(registrations.created_at, excluded.created_at),
              source_occurred_at=greatest(registrations.source_occurred_at, excluded.source_occurred_at),
              cancelled_at=coalesce(registrations.cancelled_at, excluded.cancelled_at)
        """), dict(id=value.id, person=value.participantId, target=value.activityId or value.eventId,
                   event=value.eventId, status=value.status, created=value.createdAt,
                   version=envelope.occurredAt,
                   cancelled=envelope.occurredAt if envelope.type == "registration.cancelled" else None))
        fanout_cancellation(db, value.eventId)

    def _apply(self, db: Connection, envelope: Envelope, notify: bool) -> None:
        kind, payload = envelope.type, envelope.payload
        if kind == "identity.user.updated":
            profile = Profile.model_validate(payload)
            db.execute(text("""
                INSERT INTO profiles VALUES (:id, :name, :email, :version)
                ON CONFLICT (id) DO UPDATE SET name=excluded.name, email=excluded.email,
                  source_updated_at=excluded.source_updated_at
                WHERE profiles.source_updated_at<=excluded.source_updated_at
            """), dict(id=profile.id, name=profile.name, email=str(profile.email), version=profile.updatedAt))
        elif kind in CATALOG_TYPES:
            entity_kind = kind.split(".")[1]
            entity = payload[entity_kind]
            target = Target.model_validate(entity)
            event_id = target.id if entity_kind == "event" else uuid.UUID(entity["event_id"])
            db.execute(text("""
                INSERT INTO targets VALUES (:id, :event, :title, :status, :version)
                ON CONFLICT (id) DO UPDATE SET title=excluded.title, status=excluded.status,
                  source_updated_at=excluded.source_updated_at
                WHERE targets.source_updated_at<=excluded.source_updated_at
                  AND targets.status NOT IN ('CANCELLED', 'DELETED')
            """), dict(id=target.id, event=event_id, title=target.title,
                       status="DELETED" if kind.endswith(".deleted") else target.status,
                       version=target.updated_at or envelope.occurredAt))
            if kind == "catalog.event.cancelled" and notify:
                db.execute(text("""
                    INSERT INTO cancellations VALUES (:event, :message, :occurred)
                    ON CONFLICT DO NOTHING
                """), dict(event=event_id, message=envelope.eventId, occurred=envelope.occurredAt))
                fanout_cancellation(db, event_id)
        elif kind in REGISTRATION_TYPES:
            value = Registration.model_validate(payload)
            self._registration(db, envelope, value)
            if notify and kind in REGISTRATION_ACTIONS:
                enqueue(db, envelope, f"{kind}:{value.id}", value.participantId,
                        value.id, value.activityId or value.eventId)
        elif kind == "registration.payment.requested":
            order = Order.model_validate(payload)
            value = Registration(id=order.registrationId, participantId=order.participantId,
                                 eventId=order.eventId, status="pending_payment",
                                 activityId=order.targetId if order.targetId != order.eventId else None,
                                 createdAt=envelope.occurredAt)
            self._registration(db, envelope, value)
            if notify:
                enqueue(db, envelope, f"{kind}:{order.registrationId}", order.participantId,
                        order.registrationId, order.targetId)
        elif kind in PAYMENT_TYPES:
            payment = Payment.model_validate(payload)
            if notify:
                enqueue(db, envelope, f"{kind}:{payment.paymentId}", registration=payment.registrationId)
        elif kind in CERTIFICATE_TYPES:
            certificate = Certificate.model_validate(payload)
            if notify:
                enqueue(db, envelope, f"{kind}:{certificate.certificateId}",
                        certificate.participantId, target=certificate.targetId)
        elif kind == "attendance.checked_in":
            attendance = Attendance.model_validate(payload)
            target_id = attendance.targetId or attendance.eventId
            if target_id is None:
                raise ValueError("Presenca sem destino")
            if notify:
                enqueue(db, envelope, f"{kind}:{attendance.participantId}:{target_id}",
                        attendance.participantId, target=target_id)
