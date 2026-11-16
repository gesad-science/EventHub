import json
import logging
import threading

import pika

from app.config import Settings
from app.projection import Projector

logger = logging.getLogger("reports.broker")


class Consumer:
    def __init__(self, settings: Settings, projector: Projector):
        self.settings = settings
        self.projector = projector
        self.connected = threading.Event()
        self.stopped = threading.Event()
        self.thread = threading.Thread(target=self.run, name="reports-consumer", daemon=True)

    def start(self) -> None:
        self.thread.start()

    def stop(self) -> None:
        self.stopped.set()
        self.thread.join(timeout=15)
        if self.thread.is_alive():
            raise RuntimeError("Consumidor Reports não encerrou")

    def run(self) -> None:
        while not self.stopped.is_set():
            try:
                connection = pika.BlockingConnection(pika.ConnectionParameters(
                    host=self.settings.rabbitmq_host, port=self.settings.rabbitmq_amqp_port,
                    credentials=pika.PlainCredentials(self.settings.rabbitmq_user, self.settings.rabbitmq_password),
                    socket_timeout=5, blocked_connection_timeout=5, heartbeat=30,
                ))
                try:
                    channel = connection.channel()
                    channel.queue_declare(queue="q.reports", passive=True)
                    channel.queue_bind(queue="q.reports", exchange="eventhub.events", routing_key="#")
                    channel.basic_qos(prefetch_count=100)
                    channel.basic_consume(queue="q.reports", on_message_callback=self.consume)
                    self.connected.set()
                    while not self.stopped.is_set():
                        connection.process_data_events(time_limit=self.settings.consumer_poll_seconds)
                finally:
                    self.connected.clear()
                    if connection.is_open:
                        connection.close()
            except Exception:
                self.connected.clear()
                logger.exception("Falha no consumidor Reports; reconectando")
                self.stopped.wait(1)

    def consume(self, channel, method, properties, body) -> None:
        try:
            self.projector.dispatch(json.loads(body))
        except Exception:
            logger.exception("Falha na projeção; reenvio com delivery-limit/DLQ")
            channel.basic_nack(method.delivery_tag, requeue=True)
            self.stopped.wait(1)
        else:
            channel.basic_ack(method.delivery_tag)
