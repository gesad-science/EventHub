from contextlib import asynccontextmanager

from fastapi import FastAPI

from app.database import Base, engine
from app.routers import activities, events, public


@asynccontextmanager
async def lifespan(_: FastAPI):
    # Para evoluir o schema em produção, trocar por migrações Alembic.
    Base.metadata.create_all(engine)
    yield


app = FastAPI(
    title="EventHub — Catálogo",
    description="Eventos, programação e consulta pública (RF02, RF03, RF04).",
    version="0.1.0",
    lifespan=lifespan,
)

app.include_router(events.router)
app.include_router(activities.router)
app.include_router(activities.internal)
app.include_router(public.router)


@app.get("/health", tags=["Infra"])
def health():
    return {"status": "ok", "service": "catalog"}
