import json
import logging
import threading

import pika
from sqlalchemy.exc import SQLAlchemyError

from app.config import Settings
from app.delivery import Delivery
from app.projection import Projector, ROUTING_KEYS

logger = logging.getLogger("notification.workers")


class Workers:
    def __init__(self, settings: Settings, projector: Projector, delivery: Delivery):
        self.settings = settings
        self.projector = projector
        self.delivery = delivery
        self.stopped = threading.Event()
        self.connected = threading.Event()
        self.threads = [threading.Thread(target=self.consume_loop, name="notification-consumer", daemon=True),
                        threading.Thread(target=self.deliver_loop, name="notification-sender", daemon=True)]

    def start(self) -> None:
        for thread in self.threads:
            thread.start()

    def stop(self) -> None:
        self.stopped.set()
        for thread in self.threads:
            thread.join(timeout=15)
            if thread.is_alive():
                raise RuntimeError(f"Worker {thread.name} nao encerrou")

    def consume_loop(self) -> None:
        while not self.stopped.is_set():
            try:
                self.projector.check_database()
                connection = pika.BlockingConnection(pika.ConnectionParameters(
                    host=self.settings.rabbitmq_host, port=self.settings.rabbitmq_amqp_port,
                    credentials=pika.PlainCredentials(self.settings.rabbitmq_user, self.settings.rabbitmq_password),
                    socket_timeout=5, blocked_connection_timeout=5, heartbeat=30,
                ))
                try:
                    channel = connection.channel()
                    channel.queue_declare(queue="q.notification", passive=True)
                    for key in ROUTING_KEYS:
                        channel.queue_bind(queue="q.notification", exchange="eventhub.events", routing_key=key)
                    channel.basic_qos(prefetch_count=100)
                    channel.basic_consume(queue="q.notification", on_message_callback=self.consume)
                    self.connected.set()
                    while not self.stopped.is_set():
                        connection.process_data_events(time_limit=0.1)
                finally:
                    self.connected.clear()
                    if connection.is_open:
                        connection.close()
            except Exception:
                self.connected.clear()
                logger.exception("Falha no consumidor Notification; reconectando")
                self.stopped.wait(1)

    def consume(self, channel, method, properties, body) -> None:
        try:
            self.projector.dispatch(json.loads(body))
        except SQLAlchemyError:
            logger.exception("Banco indisponivel; mensagem preservada, reconectando consumidor")
            # Closing the channel requeues the unacknowledged delivery without a hot nack loop.
            raise
        except (ValueError, KeyError, TypeError):
            logger.exception("Contrato de notificacao invalido; retry com delivery-limit/DLQ")
            channel.basic_nack(method.delivery_tag, requeue=True)
            self.stopped.wait(1)
        else:
            channel.basic_ack(method.delivery_tag)

    def deliver_loop(self) -> None:
        while not self.stopped.is_set():
            try:
                if not self.delivery.deliver_one():
                    self.stopped.wait(self.settings.worker_poll_seconds)
            except Exception:
                logger.exception("Falha no worker de envio; e-mail permanece na fila persistente")
                self.stopped.wait(1)
