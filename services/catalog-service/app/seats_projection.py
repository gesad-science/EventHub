import json
import logging
import threading
import uuid

import pika
from pydantic import BaseModel, Field
from sqlalchemy import text, update

from app.config import settings
from app.database import SessionLocal, engine
from app.models import Activity, Event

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
        connection.execute(text("""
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
    projection = SeatsProjection.model_validate(envelope["payload"])
    event_id = uuid.UUID(envelope["eventId"])
    entity = Event if projection.kind == "event" else Activity
    with SessionLocal.begin() as db:
        exists = db.get(entity, projection.targetId)
        if exists is None:
            logger.warning("Projeção ignorada para entidade removida: %s", projection.targetId)
            return
        inserted = db.execute(text("""
          INSERT INTO processed_events(event_id) VALUES (:id)
          ON CONFLICT DO NOTHING RETURNING event_id
        """), {"id": event_id}).first()
        if inserted is None:
            return
        db.execute(update(entity).where(
            entity.id == projection.targetId,
            entity.seats_revision < projection.revision,
        ).values(capacity=projection.capacity, seats_taken=projection.occupied,
                 seats_reserved=projection.reserved, seats_revision=projection.revision,
                 updated_at=entity.updated_at))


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
