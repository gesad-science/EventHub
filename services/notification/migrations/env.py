from alembic import context
from sqlalchemy import create_engine, text

from app.config import settings


def run_migrations() -> None:
    engine = create_engine(settings.database_url)
    try:
        with engine.connect() as connection:
            connection.execute(text("SELECT pg_advisory_lock(hashtext('notification_migrations'))"))
            try:
                context.configure(connection=connection)
                with context.begin_transaction():
                    context.run_migrations()
                connection.commit()
            finally:
                connection.execute(text("SELECT pg_advisory_unlock(hashtext('notification_migrations'))"))
                connection.commit()
    finally:
        engine.dispose()


run_migrations()
