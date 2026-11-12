#!/usr/bin/env python3
"""Teste da transação e recuperação do outbox em schema isolado."""
import json
import uuid
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

import pika
from sqlalchemy import create_engine, func, select, text
from sqlalchemy.orm import sessionmaker

from app.config import settings
from app.database import Base
from app.models import Event, OutboxEvent
from app.outbox import publish_one, record_event


def new_event():
    start = datetime.now(timezone.utc) + timedelta(days=30)
    return Event(
        organization_id=uuid.uuid4(), title="Teste outbox", slug=f"outbox-{uuid.uuid4().hex}",
        modality="ONLINE", online_url="https://example.com",
        starts_at=start, ends_at=start + timedelta(days=1),
    )


def main():
    schema = f"test_outbox_{uuid.uuid4().hex}"
    engine = create_engine(settings.database_url)
    with engine.begin() as conn:
        conn.execute(text(f'CREATE SCHEMA "{schema}"'))
    test_engine = engine.execution_options(schema_translate_map={None: schema})
    session_factory = sessionmaker(test_engine, expire_on_commit=False, autoflush=False)
    connection = None
    try:
        Base.metadata.create_all(test_engine)
        with session_factory() as db:
            event = new_event()
            db.add(event)
            record_event(db, event, "created")
            db.flush()
            db.rollback()
        with session_factory() as db:
            assert db.scalar(select(func.count()).select_from(Event)) == 0
            assert db.scalar(select(func.count()).select_from(OutboxEvent)) == 0

        with session_factory.begin() as db:
            event = new_event()
            db.add(event)
            record_event(db, event, "created")
            event.title = "Atualizado"
            record_event(db, event, "updated")
            event_id = str(event.id)
        with patch("app.outbox.SessionLocal", session_factory):
            with patch("app.outbox.pika.BlockingConnection", side_effect=OSError("broker indisponível")):
                try:
                    publish_one()
                except OSError:
                    pass
                else:
                    raise AssertionError("falha do broker não foi propagada")
            with session_factory() as db:
                assert db.scalar(select(func.count()).select_from(OutboxEvent).where(
                    OutboxEvent.published_at.is_(None))) == 2

            connection = pika.BlockingConnection(pika.ConnectionParameters(
                host=settings.rabbitmq_host, port=settings.rabbitmq_amqp_port,
                credentials=pika.PlainCredentials(settings.rabbitmq_user, settings.rabbitmq_password),
            ))
            channel = connection.channel()
            queue = channel.queue_declare(queue="", exclusive=True).method.queue
            channel.queue_bind(exchange="eventhub.events", queue=queue, routing_key="catalog.event.*")
            assert publish_one() and publish_one()
            assert not publish_one()
            messages = []
            for _ in range(2):
                method, _, body = channel.basic_get(queue, auto_ack=True)
                assert method is not None
                messages.append((method.routing_key, json.loads(body)))
            assert [key for key, _ in messages] == ["catalog.event.created", "catalog.event.updated"]
            assert all(body["payload"]["event"]["id"] == event_id for _, body in messages)
            with session_factory() as db:
                assert db.scalar(select(func.count()).select_from(OutboxEvent).where(
                    OutboxEvent.published_at.is_not(None))) == 2
        print("ok   rollback atômico, falha do broker, recuperação e ordem do outbox")
    finally:
        if connection:
            connection.close()
        Base.metadata.drop_all(test_engine)
        with engine.begin() as conn:
            conn.execute(text(f'DROP SCHEMA "{schema}"'))
        engine.dispose()


if __name__ == "__main__":
    main()
