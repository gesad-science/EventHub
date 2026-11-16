import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database import get_db
from app.deps import owned_activity, owned_event
from app.models import Activity, ActivityResponsible, ActivityStatus, Event, EventStatus
from app.outbox import record_event
from app.utils import aware
from app.schemas import (
    ActivityCreate, ActivityOut, ActivityUpdate,
)

router = APIRouter(tags=["Atividades — gestão"])


def _validate(event: Event, starts, ends, opens, closes, capacity, seats_taken=0):
    errors = []
    if ends <= starts:
        errors.append("ends_at deve ser posterior a starts_at")
    if starts < aware(event.starts_at) or ends > aware(event.ends_at):
        errors.append("a atividade deve estar dentro do período do evento")
    if opens and closes and closes <= opens:
        errors.append("registration_closes_at deve ser posterior a registration_opens_at")
    if closes and closes > ends:
        errors.append("as inscrições devem encerrar até o fim da atividade")
    if capacity is not None and capacity < seats_taken:
        errors.append(f"capacity não pode ser menor que as vagas já ocupadas ({seats_taken})")
    if errors:
        raise HTTPException(422, {"message": "Atividade inválida", "problems": errors})


@router.post("/api/v1/events/{event_id}/activities", response_model=ActivityOut, status_code=201)
def create_activity(body: ActivityCreate, event: Event = Depends(owned_event),
                    db: Session = Depends(get_db)):
    if event.status == EventStatus.CANCELLED:
        raise HTTPException(409, "Não é possível adicionar atividades a um evento cancelado")
    _validate(event, body.starts_at, body.ends_at, body.registration_opens_at,
              body.registration_closes_at, body.capacity)
    data = body.model_dump(exclude={"responsibles"})
    activity = Activity(**data, event_id=event.id)
    activity.responsibles = [ActivityResponsible(**r.model_dump()) for r in body.responsibles]
    db.add(activity)
    record_event(db, activity, "created")
    if event.status == EventStatus.PUBLISHED:
        record_event(db, activity, "published")
    db.commit()
    return activity


@router.get("/api/v1/events/{event_id}/activities", response_model=list[ActivityOut])
def list_event_activities(event: Event = Depends(owned_event), db: Session = Depends(get_db)):
    return db.scalars(
        select(Activity).where(Activity.event_id == event.id).order_by(Activity.starts_at)
    ).all()


@router.get("/api/v1/activities/{activity_id}", response_model=ActivityOut)
def get_activity(activity: Activity = Depends(owned_activity)):
    return activity


@router.patch("/api/v1/activities/{activity_id}", response_model=ActivityOut)
def update_activity(body: ActivityUpdate, activity: Activity = Depends(owned_activity),
                    db: Session = Depends(get_db)):
    if activity.status == ActivityStatus.CANCELLED:
        raise HTTPException(409, "Atividade cancelada não pode ser editada")
    data = body.model_dump(exclude_unset=True, exclude={"responsibles"})
    for non_null in ("title", "starts_at", "ends_at", "type", "price", "currency",
                     "registration_required", "waitlist_enabled"):
        if non_null in data and data[non_null] is None:
            raise HTTPException(422, f"{non_null} não pode ser nulo")
    g = lambda k: data.get(k, getattr(activity, k))  # noqa: E731
    _validate(activity.event, g("starts_at"), g("ends_at"), g("registration_opens_at"),
              g("registration_closes_at"), g("capacity"), activity.seats_taken + activity.seats_reserved)
    for k, v in data.items():
        setattr(activity, k, v)
    if body.responsibles is not None:
        activity.responsibles = [ActivityResponsible(**r.model_dump()) for r in body.responsibles]
    record_event(db, activity, "updated")
    db.commit()
    return activity


@router.post("/api/v1/activities/{activity_id}/cancel", response_model=ActivityOut)
def cancel_activity(activity: Activity = Depends(owned_activity), db: Session = Depends(get_db)):
    if activity.status == ActivityStatus.CANCELLED:
        raise HTTPException(409, "Atividade já está cancelada")
    activity.status = ActivityStatus.CANCELLED
    activity.cancelled_at = datetime.now(timezone.utc)
    record_event(db, activity, "cancelled")
    db.commit()
    return activity


@router.delete("/api/v1/activities/{activity_id}", status_code=204)
def delete_activity(activity: Activity = Depends(owned_activity), db: Session = Depends(get_db)):
    if activity.seats_taken + activity.seats_reserved > 0:
        raise HTTPException(409, "Atividade com inscritos não pode ser removida; cancele-a")
    record_event(db, activity, "deleted")
    db.delete(activity)
    db.commit()
