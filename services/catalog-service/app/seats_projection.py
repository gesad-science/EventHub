import json
import logging
import threading
import uuid

import pika
from pydantic import BaseModel, Field
from sqlalchemy import text, update
from datetime import datetime, timezone

from app.config import settings
from app.database import SessionLocal, engine
from app.models import Activity, Event
from app.catalog_projection import refresh_entity
from app.outbox import record_message
from app.utils import aware
from app.checkin_validation import validate_checkin

logger = logging.getLogger("catalog.seats")


class SeatsProjection(BaseModel):
    targetId: uuid.UUID
    kind: str = Field(pattern="^(event|activity)$")
    capacity: int | None = Field(ge=1)
    occupied: int = Field(ge=0)
    reserved: int = Field(ge=0)
    revision: int = Field(ge=0)


def migrate_seats():
    with engine.begin() as connection:
        connection.execute(text("SELECT pg_advisory_xact_lock(hashtext('catalog_seats_migration'))"))
        connection.execute(text("CREATE SCHEMA IF NOT EXISTS catalog_read"))
        # Tabelas existentes são migradas antes de criar os modelos de leitura.
        from app.database import Base
        Base.metadata.create_all(connection, tables=[Event.__table__, Activity.__table__])
        connection.execute(text("""
          ALTER TABLE events ADD COLUMN IF NOT EXISTS waitlist_enabled boolean NOT NULL DEFAULT false;
          ALTER TABLE activities ADD COLUMN IF NOT EXISTS waitlist_enabled boolean NOT NULL DEFAULT false;
          ALTER TABLE events ADD COLUMN IF NOT EXISTS capacity integer;
          ALTER TABLE events ADD COLUMN IF NOT EXISTS seats_taken integer NOT NULL DEFAULT 0;
          ALTER TABLE events ADD COLUMN IF NOT EXISTS seats_reserved integer NOT NULL DEFAULT 0;
          ALTER TABLE events ADD COLUMN IF NOT EXISTS seats_revision integer NOT NULL DEFAULT -1;
          ALTER TABLE events ADD COLUMN IF NOT EXISTS price numeric(10,2) NOT NULL DEFAULT 0;
          ALTER TABLE activities ADD COLUMN IF NOT EXISTS seats_reserved integer NOT NULL DEFAULT 0;
          ALTER TABLE activities ADD COLUMN IF NOT EXISTS seats_revision integer NOT NULL DEFAULT -1;
          CREATE TABLE IF NOT EXISTS processed_events(event_id uuid PRIMARY KEY);
          DO $$
          BEGIN
            IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'events'::regclass AND conname = 'ck_event_seats_non_negative') THEN
              ALTER TABLE events ADD CONSTRAINT ck_event_seats_non_negative CHECK (seats_taken >= 0 AND seats_reserved >= 0);
            END IF;
            IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'events'::regclass AND conname = 'ck_event_capacity') THEN
              ALTER TABLE events ADD CONSTRAINT ck_event_capacity CHECK (capacity IS NULL OR (capacity >= 1 AND seats_taken + seats_reserved <= capacity));
            END IF;
            IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'events'::regclass AND conname = 'ck_event_price') THEN
              ALTER TABLE events ADD CONSTRAINT ck_event_price CHECK (price >= 0);
            END IF;
            IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'activities'::regclass AND conname = 'ck_activity_registration_seats') THEN
              ALTER TABLE activities ADD CONSTRAINT ck_activity_registration_seats CHECK (
                seats_reserved >= 0 AND (capacity IS NULL OR (capacity >= 1 AND seats_taken + seats_reserved <= capacity)));
            END IF;
          END $$;
        """))


def apply_projection(envelope):
    event_id = uuid.UUID(envelope["eventId"])
    with SessionLocal.begin() as db:
        inserted = db.execute(text("""
          INSERT INTO processed_events(event_id) VALUES (:id)
          ON CONFLICT DO NOTHING RETURNING event_id
        """), {"id": event_id}).first()
        if inserted is None:
            return
        event_type = envelope["type"]
        if event_type == "checkin.attendance.requested":
            validate_checkin(db, envelope)
            return
        if event_type.startswith(("catalog.event.", "catalog.activity.")):
            kind = event_type.split(".")[1]
            refresh_entity(db, kind, uuid.UUID(envelope["payload"][kind]["id"]))
            return
        if event_type not in ("registration.seats.changed", "registration.catalog.requested"):
            raise ValueError(f"Evento não suportado: {event_type}")
        projection = SeatsProjection.model_validate(envelope["payload"])
        entity = Event if projection.kind == "event" else Activity
        exists = db.get(entity, projection.targetId)
        requested = event_type == "registration.catalog.requested"
        accepted = exists is not None
        if requested and accepted:
            parent = exists if projection.kind == "event" else exists.event
            accepted = parent.status.value == "PUBLISHED" and aware(parent.ends_at) > datetime.now(timezone.utc)
            if projection.kind == "activity":
                accepted = accepted and exists.status.value == "SCHEDULED" and exists.registration_required
                now = datetime.now(timezone.utc)
                accepted = accepted and (not exists.registration_opens_at or aware(exists.registration_opens_at) <= now)
                accepted = accepted and aware(exists.registration_closes_at or exists.starts_at) > now
        if requested:
            registration_id = uuid.UUID(envelope["payload"]["registrationId"])
            record_message(db, registration_id, "catalog.registration.accepted" if accepted else "catalog.registration.rejected", {
                "registrationId": str(registration_id), "requestId": str(event_id),
                "reason": None if accepted else "Evento ou atividade indisponível",
            }, envelope.get("traceparent"))
        if not accepted:
            logger.warning("Projeção recusada para entidade indisponível: %s", projection.targetId)
            return
        db.execute(update(entity).where(
            entity.id == projection.targetId,
            entity.seats_revision < projection.revision,
        ).values(capacity=projection.capacity, seats_taken=projection.occupied,
                 seats_reserved=projection.reserved, seats_revision=projection.revision,
                 updated_at=entity.updated_at))
        refresh_entity(db, projection.kind, projection.targetId)


def consume_seats(stop: threading.Event):
    while not stop.is_set():
        try:
            connection = pika.BlockingConnection(pika.ConnectionParameters(
                host=settings.rabbitmq_host, port=settings.rabbitmq_amqp_port,
                credentials=pika.PlainCredentials(settings.rabbitmq_user, settings.rabbitmq_password),
                socket_timeout=5, blocked_connection_timeout=5,
            ))
            try:
                channel = connection.channel()
                channel.queue_declare(queue="q.catalog", passive=True)
                while not stop.is_set():
                    method, _, body = channel.basic_get(queue="q.catalog", auto_ack=False)
                    if method is None:
                        stop.wait(0.25)
                        continue
                    try:
                        apply_projection(json.loads(body))
                        channel.basic_ack(method.delivery_tag)
                    except Exception:
                        logger.exception("Falha na projeção; reenvio ou DLQ")
                        channel.basic_nack(method.delivery_tag, requeue=True)
                        stop.wait(0.25)
            finally:
                connection.close()
        except Exception:
            logger.exception("Falha no consumidor de vagas; reconectando")
            stop.wait(1)
