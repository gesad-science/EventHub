#!/usr/bin/env bash
# Recupera somente q.reports; nao reenvia eventos para os demais consumidores.
set -euo pipefail
namespace="${NAMESPACE:-eventhub}"

kubectl -n "$namespace" exec -i deploy/certificates -- python - <<'PY'
import json

import pika
from sqlalchemy import create_engine, text

from app.config import settings
from app.messaging.broker import RabbitConnectionFactory

engine = create_engine(settings.database_url)
count = 0
try:
    with RabbitConnectionFactory(settings).connect() as connection:
        channel = connection.channel()
        channel.queue_declare(queue="q.reports", passive=True)
        channel.confirm_delivery()
        with engine.connect() as db:
            for envelope in db.execute(text("""
                SELECT envelope FROM outbox_events
                WHERE event_type IN ('certificate.issued', 'certificate.deleted')
                ORDER BY id
            """)).scalars():
                channel.basic_publish(
                    exchange="", routing_key="q.reports", body=json.dumps(envelope).encode(),
                    properties=pika.BasicProperties(
                        content_type="application/json", delivery_mode=2,
                        message_id=envelope["eventId"], type=envelope["type"]),
                    mandatory=True,
                )
                count += 1
finally:
    engine.dispose()
print(f"Reports: {count} eventos originais de certificados reenviados.")
PY

kubectl -n "$namespace" exec -i deploy/reports -- python - <<'PY'
import pika

from app.config import settings

with pika.BlockingConnection(pika.ConnectionParameters(
    host=settings.rabbitmq_host, port=settings.rabbitmq_amqp_port,
    credentials=pika.PlainCredentials(settings.rabbitmq_user, settings.rabbitmq_password),
    socket_timeout=5, blocked_connection_timeout=5, heartbeat=30,
)) as connection:
    channel = connection.channel()
    channel.confirm_delivery()
    count = channel.queue_declare(queue="q.reports.dlq", passive=True).method.message_count
    recovered = 0
    for _ in range(count):
        method, properties, body = channel.basic_get(queue="q.reports.dlq", auto_ack=False)
        if method is None:
            break
        channel.basic_publish(
            exchange="", routing_key="q.reports", body=body,
            properties=pika.BasicProperties(
                content_type="application/json", delivery_mode=2,
                message_id=properties.message_id, type=properties.type),
            mandatory=True,
        )
        channel.basic_ack(method.delivery_tag)
        recovered += 1
print(f"Reports: {recovered} mensagens recuperadas da DLQ com publisher confirms.")
print("Confira os logs e q.reports.dlq: mensagens ainda invalidas voltam para a DLQ.")
PY
