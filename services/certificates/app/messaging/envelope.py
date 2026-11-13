"""Envelope padrão do EventHub: { eventId, type, version, occurredAt, traceparent, payload }."""
from __future__ import annotations

import re
import uuid
from contextvars import ContextVar
from typing import Any

from pydantic import AwareDatetime, BaseModel

from app.models import OutboxEvent
from app.utils import utcnow

TRACEPARENT = re.compile(r"^00-(?!0{32})[0-9a-f]{32}-(?!0{16})[0-9a-f]{16}-[0-9a-f]{2}$")
traceparent_context: ContextVar[str | None] = ContextVar("traceparent", default=None)


class Envelope(BaseModel):
    eventId: uuid.UUID
    type: str
    version: int = 1
    occurredAt: AwareDatetime
    traceparent: str | None = None
    payload: dict[str, Any]


class OutboxWriter:
    """Cria a mensagem na tabela de outbox, na mesma transação da mudança de estado."""

    def build(self, event_type: str, aggregate_id: uuid.UUID, payload: dict[str, Any]) -> OutboxEvent:
        event_id = uuid.uuid4()
        envelope = Envelope(
            eventId=event_id, type=event_type, occurredAt=utcnow(),
            traceparent=traceparent_context.get(), payload=payload,
        )
        return OutboxEvent(
            event_id=event_id, aggregate_id=aggregate_id, event_type=event_type,
            envelope=envelope.model_dump(mode="json"),
        )
