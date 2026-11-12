import uuid

from fastapi import Depends, Header, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import Activity, Event


def organization_id(x_org_id: uuid.UUID | None = Header(None)) -> uuid.UUID:
    if x_org_id is None:
        raise HTTPException(403, "Usuário sem organização")
    return x_org_id


def owned_event(event_id: uuid.UUID, request: Request, org: uuid.UUID = Depends(organization_id),
                db: Session = Depends(get_db)) -> Event:
    stmt = select(Event).where(Event.id == event_id, Event.organization_id == org)
    if request.method not in ("GET", "HEAD", "OPTIONS"):
        stmt = stmt.with_for_update()
    event = db.scalar(stmt)
    if not event:
        raise HTTPException(404, "Evento não encontrado")
    return event


def owned_activity(activity_id: uuid.UUID, request: Request, org: uuid.UUID = Depends(organization_id),
                   db: Session = Depends(get_db)) -> Activity:
    stmt = select(Activity).join(Event).where(Activity.id == activity_id, Event.organization_id == org)
    if request.method not in ("GET", "HEAD", "OPTIONS"):
        event_id = db.scalar(select(Activity.event_id).join(Event).where(
            Activity.id == activity_id, Event.organization_id == org))
        if event_id is None:
            raise HTTPException(404, "Atividade não encontrada")
        db.scalar(select(Event).where(Event.id == event_id).with_for_update())
        stmt = stmt.with_for_update(of=Activity).execution_options(populate_existing=True)
    activity = db.scalar(stmt)
    if not activity:
        raise HTTPException(404, "Atividade não encontrada")
    return activity
