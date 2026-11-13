import json
import logging
import re
import threading
import uuid
from contextvars import ContextVar
from datetime import datetime, timezone

import pika
from sqlalchemy import exists, select
from sqlalchemy.orm import Session, aliased

from app.config import settings
from app.database import SessionLocal
from app.models import Activity, Event, OutboxEvent
from app.schemas import ActivityOut, EventOut

logger = logging.getLogger("catalog.outbox")
traceparent_context: ContextVar[str | None] = ContextVar("traceparent", default=None)
TRACEPARENT = re.compile(r"^00-(?!0{32})[0-9a-f]{32}-(?!0{16})[0-9a-f]{16}-[0-9a-f]{2}$")


def record_event(db: Session, entity: Event | Activity, action: str) -> None:
    db.flush()
    if isinstance(entity, Event):
        aggregate_type = "event"
        payload = {"event": EventOut.model_validate(entity).model_dump(mode="json")}
    else:
        aggregate_type = "activity"
        payload = {
            "activity": ActivityOut.model_validate(entity).model_dump(mode="json"),
            "organizationId": str(entity.event.organization_id),
            "eventStatus": entity.event.status.value,
        }
    event_id = uuid.uuid4()
    event_type = f"catalog.{aggregate_type}.{action}"
    db.add(OutboxEvent(
        event_id=event_id,
        aggregate_type=aggregate_type,
        aggregate_id=entity.id,
        event_type=event_type,
        envelope={
            "eventId": str(event_id),
            "type": event_type,
            "version": 1,
            "occurredAt": datetime.now(timezone.utc).isoformat(),
            "traceparent": traceparent_context.get(),
            "payload": payload,
        },
    ))

def record_message(db: Session, aggregate_id: uuid.UUID, event_type: str, payload: dict,
                   traceparent: str | None = None) -> None:
    event_id = uuid.uuid4()
    db.add(OutboxEvent(
        event_id=event_id, aggregate_type="registration", aggregate_id=aggregate_id,
        event_type=event_type,
        envelope={"eventId": str(event_id), "type": event_type, "version": 1,
                  "occurredAt": datetime.now(timezone.utc).isoformat(),
                  "traceparent": traceparent, "payload": payload},
    ))

def publish_one() -> bool:
    with SessionLocal.begin() as db:
        previous = aliased(OutboxEvent)
        pending = (
            select(OutboxEvent)
            .where(
                OutboxEvent.published_at.is_(None),
                ~exists().where(
                    previous.aggregate_type == OutboxEvent.aggregate_type,
                    previous.aggregate_id == OutboxEvent.aggregate_id,
                    previous.id < OutboxEvent.id,
                    previous.published_at.is_(None),
                ),
            )
            .order_by(OutboxEvent.id)
            .with_for_update(skip_locked=True)
            .limit(1)
        )
        event = db.scalar(pending)
        if event is None:
            return False
        connection = pika.BlockingConnection(pika.ConnectionParameters(
            host=settings.rabbitmq_host,
            port=settings.rabbitmq_amqp_port,
            credentials=pika.PlainCredentials(settings.rabbitmq_user, settings.rabbitmq_password),
            socket_timeout=5,
            blocked_connection_timeout=5,
            connection_attempts=1,
        ))
        try:
            channel = connection.channel()
            channel.confirm_delivery()
            channel.basic_publish(
                exchange="eventhub.events",
                routing_key=event.event_type,
                body=json.dumps(event.envelope, ensure_ascii=False).encode(),
                properties=pika.BasicProperties(
                    content_type="application/json", delivery_mode=2,
                    message_id=str(event.event_id), type=event.event_type,
                ),
            )
        finally:
            connection.close()
        event.published_at = datetime.now(timezone.utc)
        return True


def relay(stop: threading.Event) -> None:
    while not stop.is_set():
        try:
            if not publish_one():
                stop.wait(settings.outbox_poll_seconds)
        except Exception:
            logger.exception("Falha ao publicar outbox; tentando novamente")
            stop.wait(settings.outbox_poll_seconds)
