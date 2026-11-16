import uuid
from datetime import date, datetime, time, timedelta, timezone

from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import ActivityStatus, ActivityType, EventStatus, Modality
from app.read_models import CatalogActivity as Activity, CatalogEvent as Event
from app.schemas import ActivityOut, Page, PublicEventOut

router = APIRouter(prefix="/api/v1/public")


def _published_event(db: Session, id_or_slug: str) -> Event:
    try:
        cond = Event.id == uuid.UUID(id_or_slug)
    except ValueError:
        cond = Event.slug == id_or_slug
    event = db.scalar(select(Event).where(cond, Event.status == EventStatus.PUBLISHED))
    if not event:
        raise HTTPException(404, "Evento não encontrado")
    return event


@router.get("/events", response_model=Page[PublicEventOut], tags=["Eventos — consulta pública"])
def search_events(
    q: str | None = Query(None, min_length=2, description="Busca em título, resumo, descrição e cidade"),
    city: str | None = None,
    modality: Modality | None = None,
    organization_id: uuid.UUID | None = None,
    starts_from: date | None = Query(None, description="Eventos que terminam a partir desta data"),
    starts_until: date | None = Query(None, description="Eventos que começam até esta data"),
    include_past: bool = False,
    page: int = Query(1, ge=1),
    size: int = Query(20, ge=1, le=100),
    db: Session = Depends(get_db),
):
    conds = [Event.status == EventStatus.PUBLISHED]
    if q:
        like = f"%{q}%"
        conds.append(or_(Event.title.ilike(like), Event.summary.ilike(like),
                         Event.description.ilike(like), Event.city.ilike(like)))
    if city:
        conds.append(Event.city.ilike(city))
    if modality:
        conds.append(Event.modality == modality)
    if organization_id:
        conds.append(Event.organization_id == organization_id)
    if starts_from:
        conds.append(Event.ends_at >= datetime.combine(starts_from, time.min, timezone.utc))
    elif not include_past:
        conds.append(Event.ends_at >= datetime.now(timezone.utc))
    if starts_until:
        conds.append(Event.starts_at < datetime.combine(starts_until + timedelta(days=1), time.min, timezone.utc))

    total = db.scalar(select(func.count()).select_from(Event).where(*conds)) or 0
    items = db.scalars(
        select(Event).where(*conds).order_by(Event.starts_at)
        .offset((page - 1) * size).limit(size)
    ).all()
    return Page(items=items, total=total, page=page, size=size)


@router.get("/events/{id_or_slug}", response_model=PublicEventOut, tags=["Eventos — consulta pública"])
def get_event(id_or_slug: str, db: Session = Depends(get_db)):
    return _published_event(db, id_or_slug)


@router.get("/events/{id_or_slug}/activities", response_model=list[ActivityOut], tags=["Atividades — consulta pública"])
def get_schedule(
    id_or_slug: str,
    type: ActivityType | None = None,
    day: date | None = Query(None, description="Filtra atividades que ocorrem neste dia (UTC)"),
    location: str | None = None,
    only_available: bool = Query(False, description="Somente atividades com vagas / sem limite"),
    include_cancelled: bool = True,
    db: Session = Depends(get_db),
):
    event = _published_event(db, id_or_slug)
    conds = [Activity.event_id == event.id]
    if type:
        conds.append(Activity.type == type)
    if location:
        conds.append(Activity.location.ilike(f"%{location}%"))
    if day:
        start = datetime.combine(day, time.min, timezone.utc)
        conds.append(Activity.starts_at < start + timedelta(days=1))
        conds.append(Activity.ends_at >= start)
    if only_available:
        conds += [Activity.status == ActivityStatus.SCHEDULED,
                  or_(Activity.capacity.is_(None), Activity.seats_taken + Activity.seats_reserved < Activity.capacity)]
    elif not include_cancelled:
        conds.append(Activity.status == ActivityStatus.SCHEDULED)
    return db.scalars(select(Activity).where(*conds).order_by(Activity.starts_at)).all()


@router.get("/activities/{activity_id}", response_model=ActivityOut, tags=["Atividades — consulta pública"])
def get_activity(activity_id: uuid.UUID, db: Session = Depends(get_db)):
    activity = db.scalar(
        select(Activity).join(Event).where(
            Activity.id == activity_id, Event.status == EventStatus.PUBLISHED)
    )
    if not activity:
        raise HTTPException(404, "Atividade não encontrada")
    return activity
