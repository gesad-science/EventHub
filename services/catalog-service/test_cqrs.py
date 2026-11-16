#!/usr/bin/env python3
"""Valida modelos de leitura em schemas isolados, sem consumir filas reais."""
import uuid
from datetime import datetime, timedelta, timezone

from sqlalchemy import create_engine, select, text
from sqlalchemy.orm import sessionmaker

from app.catalog_projection import refresh_entity
from app.config import settings
from app.database import Base
from app.models import Activity, ActivityResponsible, Event
from app.read_models import CatalogActivity, CatalogEvent


def main():
    suffix = uuid.uuid4().hex
    write_schema, read_schema = f"test_commands_{suffix}", f"test_queries_{suffix}"
    engine = create_engine(settings.database_url)
    with engine.begin() as db:
        db.execute(text(f'CREATE SCHEMA "{write_schema}"'))
        db.execute(text(f'CREATE SCHEMA "{read_schema}"'))
    isolated = engine.execution_options(schema_translate_map={None: write_schema, "catalog_read": read_schema})
    sessions = sessionmaker(isolated, expire_on_commit=False)
    try:
        Base.metadata.create_all(isolated)
        starts = datetime.now(timezone.utc) + timedelta(days=30)
        with sessions.begin() as db:
            event = Event(organization_id=uuid.uuid4(), title="Comando inicial", slug=suffix,
                          status="PUBLISHED", modality="ONLINE", starts_at=starts, ends_at=starts + timedelta(days=1))
            db.add(event)
            db.flush()
            activity = Activity(event_id=event.id, title="Oficina", starts_at=starts, ends_at=event.ends_at, capacity=5)
            db.add(activity)
            db.flush()
            db.add(ActivityResponsible(activity_id=activity.id, name="Responsável", role="Palestrante"))
            event_id, activity_id = event.id, activity.id
        with sessions.begin() as db:
            assert db.get(CatalogEvent, event_id) is None
            refresh_entity(db, "event", event_id)
            refresh_entity(db, "activity", activity_id)
        with sessions.begin() as db:
            assert db.get(CatalogEvent, event_id).title == "Comando inicial"
            assert db.get(CatalogActivity, activity_id).responsibles[0].name == "Responsável"
            db.get(Event, event_id).title = "Comando atualizado"
        with sessions.begin() as db:
            assert db.get(CatalogEvent, event_id).title == "Comando inicial"
            refresh_entity(db, "event", event_id)
        with sessions.begin() as db:
            assert db.get(CatalogEvent, event_id).title == "Comando atualizado"
            db.delete(db.get(Activity, activity_id))
        with sessions.begin() as db:
            refresh_entity(db, "activity", activity_id)
        with sessions() as db:
            assert db.scalar(select(CatalogActivity).where(CatalogActivity.id == activity_id)) is None
        print("ok   CQRS usa tabelas distintas, mantém leitura anterior até projeção, projeta responsáveis e exclusão")
    finally:
        Base.metadata.drop_all(isolated)
        with engine.begin() as db:
            db.execute(text(f'DROP SCHEMA "{read_schema}"'))
            db.execute(text(f'DROP SCHEMA "{write_schema}"'))
        engine.dispose()


if __name__ == "__main__":
    main()
