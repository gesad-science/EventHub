import uuid
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database import get_db
from app.deps import organization_id, owned_event
from app.models import ActivityStatus, Event, EventStatus, Modality
from app.outbox import record_event
from app.schemas import EventCancel, EventCreate, EventOut, EventUpdate
from app.utils import aware, slugify

router = APIRouter(prefix="/api/v1/events", tags=["Eventos — gestão"])


def _check_period(starts, ends):
    if ends <= starts:
        raise HTTPException(422, "ends_at deve ser posterior a starts_at")


@router.post("", response_model=EventOut, status_code=201)
def create_event(body: EventCreate, org: uuid.UUID = Depends(organization_id),
                 db: Session = Depends(get_db)):
    _check_period(body.starts_at, body.ends_at)
    event = Event(**body.model_dump(), organization_id=org, slug=slugify(body.title))
    db.add(event)
    record_event(db, event, "created")
    db.commit()
    return event


@router.get("", response_model=list[EventOut])
def list_my_events(status: EventStatus | None = None, org: uuid.UUID = Depends(organization_id),
                   db: Session = Depends(get_db)):
    stmt = select(Event).where(Event.organization_id == org).order_by(Event.starts_at.desc())
    if status:
        stmt = stmt.where(Event.status == status)
    return db.scalars(stmt).all()


@router.get("/{event_id}", response_model=EventOut)
def get_my_event(event: Event = Depends(owned_event)):
    return event


@router.patch("/{event_id}", response_model=EventOut)
def update_event(body: EventUpdate, event: Event = Depends(owned_event),
                 db: Session = Depends(get_db)):
    if event.status == EventStatus.CANCELLED:
        raise HTTPException(409, "Evento cancelado não pode ser editado")
    data = body.model_dump(exclude_unset=True)
    for non_null in ("title", "starts_at", "ends_at", "modality", "price", "waitlist_enabled"):
        if non_null in data and data[non_null] is None:
            raise HTTPException(422, f"{non_null} não pode ser nulo")
    starts = data.get("starts_at", event.starts_at)
    ends = data.get("ends_at", event.ends_at)
    _check_period(starts, ends)
    # Novo período precisa continuar contendo todas as atividades ativas
    for a in event.activities:
        if a.status == ActivityStatus.SCHEDULED and (aware(a.starts_at) < starts or aware(a.ends_at) > ends):
            raise HTTPException(422, f"Atividade '{a.title}' ficaria fora do novo período do evento")
    for k, v in data.items():
        setattr(event, k, v)
    record_event(db, event, "updated")
    db.commit()
    return event


@router.post("/{event_id}/publish", response_model=EventOut)
def publish_event(event: Event = Depends(owned_event), db: Session = Depends(get_db)):
    if event.status != EventStatus.DRAFT:
        raise HTTPException(409, f"Apenas eventos em DRAFT podem ser publicados (atual: {event.status.value})")
    problems = []
    if not event.description:
        problems.append("description é obrigatória")
    if event.modality in (Modality.PRESENCIAL, Modality.HIBRIDO) and not event.venue:
        problems.append("venue é obrigatório para eventos presenciais/híbridos")
    if event.modality in (Modality.ONLINE, Modality.HIBRIDO) and not event.online_url:
        problems.append("online_url é obrigatório para eventos online/híbridos")
    if aware(event.ends_at) <= datetime.now(timezone.utc):
        problems.append("o período do evento já terminou")
    if problems:
        raise HTTPException(422, {"message": "Evento não pode ser publicado", "problems": problems})
    event.status = EventStatus.PUBLISHED
    event.published_at = datetime.now(timezone.utc)
    record_event(db, event, "published")
    for activity in event.activities:
        if activity.status == ActivityStatus.SCHEDULED:
            record_event(db, activity, "published")
    db.commit()
    return event


@router.post("/{event_id}/cancel", response_model=EventOut)
def cancel_event(body: EventCancel, event: Event = Depends(owned_event),
                 db: Session = Depends(get_db)):
    if event.status == EventStatus.CANCELLED:
        raise HTTPException(409, "Evento já está cancelado")
    now = datetime.now(timezone.utc)
    event.status = EventStatus.CANCELLED
    event.cancelled_at = now
    event.cancellation_reason = body.reason
    for a in event.activities:  # cancelamento em cascata
        if a.status == ActivityStatus.SCHEDULED:
            a.status = ActivityStatus.CANCELLED
            a.cancelled_at = now
            record_event(db, a, "cancelled")
    record_event(db, event, "cancelled")
    db.commit()
    return event
