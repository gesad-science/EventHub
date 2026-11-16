"""Integração com o RabbitMQ: relay do outbox e consumidor da fila q.certificates.

Os dois são workers em thread com reconexão, no mesmo modelo do Catalog. Funcionam com
várias réplicas: o relay usa `FOR UPDATE SKIP LOCKED` e a fila tem consumidores concorrentes.
"""
from __future__ import annotations

import json
import logging
import threading
from abc import ABC, abstractmethod

import pika
from sqlalchemy import select
from sqlalchemy.orm import sessionmaker

from app.config import Settings
from app.messaging.handlers import MessageDispatcher
from app.models import OutboxEvent
from app.utils import utcnow

logger = logging.getLogger("certificates.broker")
EXCHANGE = "eventhub.events"
QUEUE = "q.certificates"


class RabbitConnectionFactory:
    def __init__(self, settings: Settings):
        self._parameters = pika.ConnectionParameters(
            host=settings.rabbitmq_host, port=settings.rabbitmq_amqp_port,
            credentials=pika.PlainCredentials(settings.rabbitmq_user, settings.rabbitmq_password),
            socket_timeout=5, blocked_connection_timeout=5, connection_attempts=1, heartbeat=30,
        )

    def connect(self) -> pika.BlockingConnection:
        return pika.BlockingConnection(self._parameters)


class BackgroundWorker(ABC):
    """Template Method: laço com reconexão; as subclasses implementam `run_connected`."""

    name = "worker"
    retry_seconds = 1.0

    def __init__(self, connections: RabbitConnectionFactory):
        self._connections = connections
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        self._thread = threading.Thread(target=self._loop, name=self.name, daemon=True)
        self._thread.start()

    def stop(self, timeout: float = 15) -> None:
        self._stop.set()
        if self._thread:
            self._thread.join(timeout)

    def _loop(self) -> None:
        while not self._stop.is_set():
            try:
                connection = self._connections.connect()
                try:
                    self.run_connected(connection.channel())
                finally:
                    if connection.is_open:
                        connection.close()
            except Exception:
                logger.exception("%s: falha de comunicação com o RabbitMQ; reconectando", self.name)
                self._stop.wait(self.retry_seconds)

    @abstractmethod
    def run_connected(self, channel) -> None: ...


class OutboxRelay(BackgroundWorker):
    name = "outbox-relay"

    def __init__(self, connections: RabbitConnectionFactory, session_factory: sessionmaker,
                 poll_seconds: float):
        super().__init__(connections)
        self._session_factory = session_factory
        self._poll_seconds = poll_seconds

    def run_connected(self, channel) -> None:
        channel.confirm_delivery()
        while not self._stop.is_set():
            if not self.publish_one(channel):
                self._stop.wait(self._poll_seconds)

    def publish_one(self, channel) -> bool:
        with self._session_factory.begin() as db:
            event = db.scalar(
                select(OutboxEvent).where(OutboxEvent.published_at.is_(None))
                .order_by(OutboxEvent.id).with_for_update(skip_locked=True).limit(1))
            if event is None:
                return False
            # Com confirm_delivery, basic_publish só retorna depois do ack do broker.
            channel.basic_publish(
                exchange=EXCHANGE, routing_key=event.event_type,
                body=json.dumps(event.envelope, ensure_ascii=False).encode(),
                properties=pika.BasicProperties(
                    content_type="application/json", delivery_mode=2,
                    message_id=str(event.event_id), type=event.event_type,
                ),
            )
            event.published_at = utcnow()
            return True


class QueueConsumer(BackgroundWorker):
    name = "certificates-consumer"

    def __init__(self, connections: RabbitConnectionFactory, dispatcher: MessageDispatcher,
                 poll_seconds: float):
        super().__init__(connections)
        self._dispatcher = dispatcher
        self._poll_seconds = poll_seconds

    def run_connected(self, channel) -> None:
        # A fila (quorum + DLQ) já existe pela topologia; aqui só garantimos os bindings,
        # o que é idempotente e não depende de reiniciar o broker.
        channel.queue_declare(queue=QUEUE, passive=True)
        for routing_key in self._dispatcher.routing_keys:
            channel.queue_bind(queue=QUEUE, exchange=EXCHANGE, routing_key=routing_key)
        while not self._stop.is_set():
            method, _, body = channel.basic_get(queue=QUEUE, auto_ack=False)
            if method is None:
                self._stop.wait(self._poll_seconds)
                continue
            try:
                self._dispatcher.dispatch(json.loads(body))
                channel.basic_ack(method.delivery_tag)
            except Exception:
                # Reenvio; após x-delivery-limit (5) o RabbitMQ manda para q.certificates.dlq.
                logger.exception("Falha ao processar mensagem; reenvio ou DLQ")
                channel.basic_nack(method.delivery_tag, requeue=True)
                self._stop.wait(self._poll_seconds)
