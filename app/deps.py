import uuid

from fastapi import Depends, Header, HTTPException
from sqlalchemy.orm import Session

from app.database import get_db
from app.models import Activity, Event


def organization_id(x_organization_id: uuid.UUID = Header(...)) -> uuid.UUID:
    """Stub de autenticação: o API Gateway/serviço de identidade deve injetar
    o header X-Organization-Id após validar o token do organizador."""
    return x_organization_id


def owned_event(event_id: uuid.UUID, org: uuid.UUID = Depends(organization_id),
                db: Session = Depends(get_db)) -> Event:
    event = db.get(Event, event_id)
    if not event or event.organization_id != org:
        raise HTTPException(404, "Evento não encontrado")
    return event


def owned_activity(activity_id: uuid.UUID, org: uuid.UUID = Depends(organization_id),
                   db: Session = Depends(get_db)) -> Activity:
    activity = db.get(Activity, activity_id)
    if not activity or activity.event.organization_id != org:
        raise HTTPException(404, "Atividade não encontrada")
    return activity
