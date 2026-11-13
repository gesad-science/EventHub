from sqlalchemy.orm import relationship

from app.database import Base
from app.models import Activity, ActivityResponsible, Event


class CatalogEvent(Base):
    __table__ = Event.__table__.to_metadata(Base.metadata, schema="catalog_read")


class CatalogActivity(Base):
    __table__ = Activity.__table__.to_metadata(Base.metadata, schema="catalog_read")
    event = relationship(CatalogEvent, foreign_keys=[__table__.c.event_id])


class CatalogResponsible(Base):
    __table__ = ActivityResponsible.__table__.to_metadata(Base.metadata, schema="catalog_read")


CatalogActivity.responsibles = relationship(
    CatalogResponsible, foreign_keys=[CatalogResponsible.__table__.c.activity_id],
    lazy="selectin",
)
