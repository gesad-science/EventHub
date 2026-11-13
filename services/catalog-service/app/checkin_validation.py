import uuid
from datetime import datetime, timezone
from typing import Literal

from pydantic import AwareDatetime, BaseModel
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models import Activity, Event
from app.outbox import record_message
from app.utils import aware


class CheckinRequest(BaseModel):
    requestId: uuid.UUID
    registrationId: uuid.UUID
    participantId: uuid.UUID
    eventId: uuid.UUID
    targetId: uuid.UUID
    organizationId: uuid.UUID
    kind: Literal["event", "activity"]
    requestedAt: AwareDatetime


def rejection_reason(request: CheckinRequest, event: Event | None,
                     activity: Activity | None, now: datetime) -> str | None:
    if event is None or event.organization_id != request.organizationId:
        return "Evento não encontrado nesta organização."
    if event.status.value != "PUBLISHED":
        return "O evento não está publicado ou foi cancelado."
    if request.kind == "event" and request.targetId != event.id:
        return "Destino do check-in não corresponde ao evento."
    if request.kind == "activity" and (activity is None or activity.event_id != event.id):
        return "Atividade não encontrada neste evento."
    if activity is not None and activity.status.value != "SCHEDULED":
        return "A atividade foi cancelada."
    for target in [event] + ([activity] if activity is not None else []):
        if not (aware(target.starts_at) <= now < aware(target.ends_at)):
            return "Check-in permitido somente durante o período do evento ou atividade."
        if not (aware(target.starts_at) <= request.requestedAt < aware(target.ends_at)):
            return "A solicitação foi feita fora do período do evento ou atividade."
    if request.requestedAt > now:
        return "A solicitação de check-in está no futuro."
    return None


def validate_checkin(db: Session, envelope: dict) -> None:
    request = CheckinRequest.model_validate(envelope["payload"])
    if str(request.requestId) != envelope["eventId"]:
        raise ValueError("Correlação do pedido de check-in inválida")
    event = db.scalar(select(Event).where(Event.id == request.eventId).with_for_update(read=True))
    activity = None
    if request.kind == "activity":
        activity = db.scalar(select(Activity).where(Activity.id == request.targetId).with_for_update(read=True))
    reason = rejection_reason(request, event, activity, datetime.now(timezone.utc))
    # Preserve Go timestamp precision when echoing correlation data.
    record_message(
        db, request.registrationId,
        "catalog.checkin.rejected" if reason else "catalog.checkin.accepted",
        {**request.model_dump(mode="json"), "requestedAt": envelope["payload"]["requestedAt"], "reason": reason},
        envelope.get("traceparent"),
    )
