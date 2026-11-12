from sqlalchemy import delete, select, text
from sqlalchemy.dialects.postgresql import insert

from app.models import Activity, ActivityResponsible, Event
from app.read_models import CatalogActivity, CatalogEvent, CatalogResponsible


def refresh_entity(db, kind, entity_id):
    db.execute(text("SELECT pg_advisory_xact_lock(hashtext(:id))"),
               {"id": f"catalog_read:{kind}:{entity_id}"})
    source, target = (Event, CatalogEvent) if kind == "event" else (Activity, CatalogActivity)
    row = db.execute(select(source.__table__).where(source.id == entity_id)).mappings().first()
    if row is None:
        if kind == "activity":
            db.execute(delete(CatalogResponsible).where(CatalogResponsible.activity_id == entity_id))
        db.execute(delete(target).where(target.id == entity_id))
        return
    statement = insert(target.__table__).values(dict(row))
    db.execute(statement.on_conflict_do_update(
        index_elements=["id"], set_={column.name: statement.excluded[column.name]
                                    for column in target.__table__.columns if column.name != "id"},
    ))
    if kind == "activity":
        db.execute(delete(CatalogResponsible).where(CatalogResponsible.activity_id == entity_id))
        for responsible in db.execute(select(ActivityResponsible.__table__).where(
                ActivityResponsible.activity_id == entity_id)).mappings():
            db.execute(insert(CatalogResponsible.__table__).values(dict(responsible)))


def backfill_read_model(db):
    for event_id in db.scalars(select(Event.id)):
        refresh_entity(db, "event", event_id)
    for activity_id in db.scalars(select(Activity.id)):
        refresh_entity(db, "activity", activity_id)
