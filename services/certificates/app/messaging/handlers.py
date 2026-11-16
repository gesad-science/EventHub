"""Handlers das mensagens consumidas (um por tipo de evento) e o dispatcher que os escolhe.

O dispatcher garante, numa única transação, a deduplicação pelo `eventId` (inbox) e a
aplicação do evento. Tipos sem handler são confirmados e ignorados (compatibilidade futura).
"""
from __future__ import annotations

import logging
import uuid
from abc import ABC, abstractmethod
from collections.abc import Iterable
from datetime import datetime
from fnmatch import fnmatchcase
from typing import Any

from pydantic import AliasChoices, AwareDatetime, BaseModel, ConfigDict, Field

from app.messaging.envelope import Envelope
from app.models import CatalogTarget, RegistrationProjection, UserProfile
from app.repositories import UnitOfWork
from app.services import UnitOfWorkFactory
from app.utils import aware

logger = logging.getLogger("certificates.handlers")


class MessageHandler(ABC):
    patterns: tuple[str, ...] = ()

    def handles(self, event_type: str) -> bool:
        return any(fnmatchcase(event_type, pattern) for pattern in self.patterns)

    @abstractmethod
    def handle(self, uow: UnitOfWork, envelope: Envelope) -> None: ...


# ---------- Catalog ----------
class _CatalogEntity(BaseModel):
    model_config = ConfigDict(extra="ignore")
    id: uuid.UUID
    title: str
    status: str
    starts_at: datetime
    ends_at: datetime
    updated_at: datetime | None = None


class _CatalogEvent(_CatalogEntity):
    organization_id: uuid.UUID


class _CatalogActivity(_CatalogEntity):
    event_id: uuid.UUID


class CatalogTargetHandler(MessageHandler):
    """Mantém a cópia local de eventos e atividades usada para checar RN06/RN07."""

    patterns = ("catalog.event.*", "catalog.activity.*")

    def handle(self, uow: UnitOfWork, envelope: Envelope) -> None:
        if envelope.type.startswith("catalog.event."):
            event = _CatalogEvent.model_validate(envelope.payload["event"])
            target = self._target(envelope, event, kind="event", event_id=event.id,
                                  organization_id=event.organization_id, event_status=None)
        else:
            activity = _CatalogActivity.model_validate(envelope.payload["activity"])
            target = self._target(envelope, activity, kind="activity", event_id=activity.event_id,
                                  organization_id=uuid.UUID(str(envelope.payload["organizationId"])),
                                  event_status=envelope.payload.get("eventStatus"))
        uow.targets.upsert(target)

    @staticmethod
    def _target(envelope: Envelope, entity: _CatalogEntity, **fields: Any) -> CatalogTarget:
        status = "DELETED" if envelope.type.endswith(".deleted") else entity.status
        return CatalogTarget(
            id=entity.id, title=entity.title, status=status, starts_at=aware(entity.starts_at),
            ends_at=aware(entity.ends_at), source_updated_at=aware(entity.updated_at or envelope.occurredAt),
            **fields,
        )


# ---------- Checkin ----------
class AttendancePayload(BaseModel):
    """Contrato de attendance.checked_in (a ser publicado pelo Checkin)."""

    model_config = ConfigDict(extra="ignore")
    participantId: uuid.UUID = Field(validation_alias=AliasChoices("participantId", "userId"))
    targetId: uuid.UUID | None = Field(None, validation_alias=AliasChoices("targetId", "activityId"))
    eventId: uuid.UUID | None = None
    checkedInAt: AwareDatetime | None = None

    def resolved_target(self) -> uuid.UUID:
        target = self.targetId or self.eventId
        if target is None:
            raise ValueError("attendance.checked_in sem targetId/activityId/eventId")
        return target


class AttendanceHandler(MessageHandler):
    patterns = ("attendance.checked_in",)

    def handle(self, uow: UnitOfWork, envelope: Envelope) -> None:
        payload = AttendancePayload.model_validate(envelope.payload)
        uow.attendances.record(payload.participantId, payload.resolved_target(),
                               payload.checkedInAt or envelope.occurredAt)


# ---------- Registration ----------
class _RegistrationPayload(BaseModel):
    model_config = ConfigDict(extra="ignore")
    id: uuid.UUID
    participantId: uuid.UUID
    eventId: uuid.UUID
    activityId: uuid.UUID | None = None
    status: str


class RegistrationHandler(MessageHandler):
    patterns = ("registration.confirmed", "registration.cancelled", "registration.updated")

    def handle(self, uow: UnitOfWork, envelope: Envelope) -> None:
        payload = _RegistrationPayload.model_validate(envelope.payload)
        uow.registrations.upsert(RegistrationProjection(
            id=payload.id, participant_id=payload.participantId,
            target_id=payload.activityId or payload.eventId,
            status=payload.status, source_occurred_at=envelope.occurredAt,
        ))


class ProfilePayload(BaseModel):
    id: uuid.UUID
    name: str = Field(min_length=2, max_length=200)
    email: str = Field(min_length=3, max_length=320)
    updatedAt: AwareDatetime


class ProfileHandler(MessageHandler):
    patterns = ("identity.user.updated",)

    def handle(self, uow: UnitOfWork, envelope: Envelope) -> None:
        profile = ProfilePayload.model_validate(envelope.payload)
        uow.profiles.upsert(UserProfile(
            id=profile.id, name=profile.name, email=profile.email, source_updated_at=profile.updatedAt))


class MessageDispatcher:
    def __init__(self, uow_factory: UnitOfWorkFactory, handlers: Iterable[MessageHandler]):
        self._uow_factory = uow_factory
        self._handlers = list(handlers)

    @property
    def routing_keys(self) -> list[str]:
        """Routing keys AMQP equivalentes aos padrões (o `*` do topic coincide com o do fnmatch aqui)."""
        return [pattern for handler in self._handlers for pattern in handler.patterns]

    def dispatch(self, raw: dict[str, Any]) -> bool:
        """Aplica a mensagem. Devolve False se ela foi ignorada (duplicada ou sem handler)."""
        envelope = Envelope.model_validate(raw)
        handler = next((h for h in self._handlers if h.handles(envelope.type)), None)
        with self._uow_factory() as uow:
            if not uow.inbox.claim(envelope.eventId):
                return False
            if handler is None:
                logger.info("Tipo sem handler ignorado: %s", envelope.type)
                return False
            handler.handle(uow, envelope)
            return True


def default_handlers() -> list[MessageHandler]:
    return [CatalogTargetHandler(), AttendanceHandler(), RegistrationHandler(), ProfileHandler()]
