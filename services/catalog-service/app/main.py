from contextlib import asynccontextmanager
from http import HTTPStatus
import threading

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.openapi.utils import get_openapi
from fastapi.responses import JSONResponse
from sqlalchemy import text
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.config import settings
from app.database import Base, engine, SessionLocal
from app.models import Event, Activity
from app.catalog_projection import backfill_read_model
from app.seats_projection import consume_seats, migrate_seats
from app.outbox import record_event
from app.outbox import TRACEPARENT, relay, traceparent_context
from app.routers import activities, events, public


@asynccontextmanager
async def lifespan(_: FastAPI):
    # Para evoluir o schema em produção, trocar por migrações Alembic.
    migrate_seats()
    Base.metadata.create_all(engine)
    with SessionLocal.begin() as db:
        backfill_read_model(db)
        for event in db.query(Event).all():
            record_event(db, event, "updated")
        for activity in db.query(Activity).all():
            record_event(db, activity, "updated")
    stop = threading.Event()
    worker = threading.Thread(target=relay, args=(stop,), name="outbox-relay")
    worker.start()
    consumer = threading.Thread(target=consume_seats, args=(stop,), name="seats-projection")
    consumer.start()
    try:
        yield
    finally:
        stop.set()
        worker.join(timeout=15)
        consumer.join(timeout=15)
        if worker.is_alive():
            raise RuntimeError("outbox relay não encerrou")
        if consumer.is_alive():
            raise RuntimeError("consumidor de vagas não encerrou")


app = FastAPI(
    title="EventHub — Catálogo",
    description="Eventos, programação e consulta pública (RF02, RF03, RF04).",
    version="0.1.0",
    lifespan=lifespan,
    docs_url="/catalog/docs",
    redoc_url=None,
    openapi_url="/catalog/openapi.json",
    openapi_tags=[
        {"name": "Eventos — gestão", "description": "Criação, consulta, atualização, publicação e cancelamento de eventos."},
        {"name": "Atividades — gestão", "description": "Criação, consulta, atualização, cancelamento e exclusão de atividades."},
        {"name": "Eventos — consulta pública", "description": "Busca e detalhes de eventos publicados."},
        {"name": "Atividades — consulta pública", "description": "Programação e detalhes de atividades públicas."},
    ],
)

app.include_router(events.router)
app.include_router(activities.router)
app.include_router(public.router)


def catalog_openapi():
    if app.openapi_schema is None:
        schema = get_openapi(
            title=app.title, version=app.version, description=app.description,
            routes=app.routes, tags=app.openapi_tags,
        )
        schema.setdefault("components", {}).setdefault("securitySchemes", {})["BearerAuth"] = {
            "type": "http", "scheme": "bearer", "bearerFormat": "JWT",
        }
        for path in schema["paths"].values():
            for operation in path.values():
                if "Eventos — gestão" in operation.get("tags", []) or "Atividades — gestão" in operation.get("tags", []):
                    operation["security"] = [{"BearerAuth": []}]
        app.openapi_schema = schema
    return app.openapi_schema


app.openapi = catalog_openapi


@app.middleware("http")
async def capture_traceparent(request: Request, call_next):
    value = request.headers.get("traceparent")
    token = traceparent_context.set(value if value and TRACEPARENT.fullmatch(value) else None)
    try:
        return await call_next(request)
    finally:
        traceparent_context.reset(token)


@app.exception_handler(StarletteHTTPException)
async def http_problem(_: Request, exc: StarletteHTTPException):
    detail = exc.detail.get("message", str(exc.detail)) if isinstance(exc.detail, dict) else str(exc.detail)
    body = {"type": "about:blank", "title": HTTPStatus(exc.status_code).phrase,
            "status": exc.status_code, "detail": detail}
    if isinstance(exc.detail, dict) and "problems" in exc.detail:
        body["errors"] = exc.detail["problems"]
    return JSONResponse(body, status_code=exc.status_code, headers=exc.headers,
                        media_type="application/problem+json")


@app.exception_handler(RequestValidationError)
async def validation_problem(_: Request, exc: RequestValidationError):
    errors = [{"loc": error["loc"], "msg": error["msg"], "type": error["type"]}
              for error in exc.errors()]
    return JSONResponse(
        {"type": "about:blank", "title": "Unprocessable Entity", "status": 422,
         "detail": "Requisição inválida", "errors": errors},
        status_code=422, media_type="application/problem+json",
    )


@app.get("/health", tags=["Infra"])
def health():
    return {"status": "ok", "service": "catalog"}


@app.get("/health/ready", tags=["Infra"])
def ready():
    with engine.connect() as connection:
        connection.execute(text("SELECT 1"))
    return {"status": "ok", "service": "catalog"}
