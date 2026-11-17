"""Conexão com o RabbitMQ: publica os eventos do outbox e consome a fila q.payment.

O exchange, a fila e os bindings já existem (infra/k8s/rabbitmq/topology.json); aqui só são
verificados (declaração passiva), para não divergir dos argumentos da fila quorum."""

import asyncio
import json
import logging
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime

import aio_pika
from aio_pika.abc import AbstractIncomingMessage, AbstractRobustConnection

from .service import InvalidEvent

log = logging.getLogger(__name__)

Handler = Callable[[dict, str], Awaitable[str]]


class Broker:
    def __init__(self, url: str, exchange: str, queue: str, handler: Handler, *, prefetch: int = 10):
        self._url = url
        self._exchange_name = exchange
        self._queue_name = queue
        self._handler = handler
        self._prefetch = prefetch
        self._connection: AbstractRobustConnection | None = None
        self._publish_channel: aio_pika.abc.AbstractRobustChannel | None = None
        self._exchange: aio_pika.abc.AbstractExchange | None = None

    @property
    def ready(self) -> bool:
        # Durante a reconexão do connect_robust a conexão segue "aberta", mas o canal fica fechado.
        return self._exchange is not None and self._publish_channel is not None and not self._publish_channel.is_closed

    async def run(self) -> None:
        """Conecta com retry. Depois da primeira conexão o connect_robust reconecta sozinho
        (e restaura canal e consumer)."""
        delay = 1.0
        while True:
            try:
                await self._connect()
                log.info("conectado ao RabbitMQ (exchange %s, fila %s)", self._exchange_name, self._queue_name)
                await asyncio.Future()
            except asyncio.CancelledError:
                raise
            except Exception as err:
                log.warning("RabbitMQ indisponível (%s); nova tentativa em %.0fs", err, delay)
                await self.close()
                await asyncio.sleep(delay)
                delay = min(delay * 2, 15)

    async def _connect(self) -> None:
        self._connection = await aio_pika.connect_robust(self._url, client_properties={"connection_name": "payment"})
        self._publish_channel = await self._connection.channel(publisher_confirms=True)
        self._exchange = await self._publish_channel.get_exchange(self._exchange_name, ensure=True)
        consume_channel = await self._connection.channel()
        await consume_channel.set_qos(prefetch_count=self._prefetch)
        queue = await consume_channel.get_queue(self._queue_name, ensure=True)
        await queue.consume(self._on_message)

    async def close(self) -> None:
        self._exchange = None
        self._publish_channel = None
        if self._connection is not None:
            try:
                await self._connection.close()
            except Exception:
                pass
            self._connection = None

    async def publish(self, event_type: str, envelope: dict) -> None:
        if self._exchange is None:
            raise ConnectionError("RabbitMQ não conectado")
        headers = {"traceparent": envelope["traceparent"]} if envelope.get("traceparent") else {}
        message = aio_pika.Message(
            body=json.dumps(envelope).encode(),
            content_type="application/json",
            delivery_mode=aio_pika.DeliveryMode.PERSISTENT,
            message_id=envelope["eventId"],
            type=event_type,
            timestamp=datetime.now(UTC),
            headers=headers,
        )
        # Com publisher confirms o publish só retorna depois que o broker aceitou a mensagem.
        await self._exchange.publish(message, routing_key=event_type, mandatory=False)

    async def _on_message(self, message: AbstractIncomingMessage) -> None:
        try:
            envelope = json.loads(message.body)
            if not isinstance(envelope, dict):
                raise ValueError("envelope não é um objeto")
        except ValueError as err:
            log.error("mensagem inválida em %s (%s); enviada para a DLQ", self._queue_name, err)
            await message.reject(requeue=False)
            return
        try:
            outcome = await self._handler(envelope, message.routing_key or "")
        except InvalidEvent as err:
            log.error("evento descartado para a DLQ: %s", err)
            await message.reject(requeue=False)
            return
        except Exception:
            # Volta para a fila; a fila quorum manda para a DLQ depois de x-delivery-limit entregas.
            log.exception("falha ao processar %s; devolvendo para a fila", envelope.get("type"))
            await asyncio.sleep(1)
            await message.nack(requeue=True)
            return
        await message.ack()
        payload = envelope.get("payload")
        registration_id = payload.get("registrationId") if isinstance(payload, dict) else None
        traceparent = envelope.get("traceparent") or ""
        trace_id = traceparent.split("-")[1] if traceparent.count("-") == 3 else "-"
        log.info("evento %s %s: %s (registration=%s trace=%s)", envelope.get("type"), envelope.get("eventId"),
                 outcome, registration_id, trace_id)
