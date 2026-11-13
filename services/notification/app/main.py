import logging
from contextlib import asynccontextmanager
from http import HTTPStatus

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from sqlalchemy import create_engine, text
from sqlalchemy.exc import SQLAlchemyError
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.config import settings
from app.delivery import Delivery, SmtpSender
from app.projection import Projector
from app.workers import Workers

logging.basicConfig(level=logging.INFO)
logging.getLogger("pika").setLevel(logging.WARNING)
logger = logging.getLogger("notification.api")


@asynccontextmanager
async def lifespan(app: FastAPI):
    engine = create_engine(settings.database_url, pool_pre_ping=True)
    workers = Workers(settings, Projector(engine), Delivery(engine, settings, SmtpSender(settings)))
    app.state.engine = engine
    app.state.workers = workers
    workers.start()
    try:
        yield
    finally:
        try:
            workers.stop()
        finally:
            engine.dispose()


app = FastAPI(title="EventHub - Notification", version="0.1.0", lifespan=lifespan,
              docs_url="/notification/docs", openapi_url="/notification/openapi.json", redoc_url=None)


@app.exception_handler(StarletteHTTPException)
async def http_error(_: Request, error: StarletteHTTPException):
    return JSONResponse({"type": "about:blank", "status": error.status_code,
                         "title": HTTPStatus(error.status_code).phrase, "detail": str(error.detail)},
                        status_code=error.status_code, media_type="application/problem+json")


@app.exception_handler(SQLAlchemyError)
async def database_error(_: Request, error: SQLAlchemyError):
    logger.error("Banco Notification indisponivel", exc_info=error)
    return JSONResponse({"type": "about:blank", "status": 503, "title": "Service Unavailable",
                         "detail": "Notificacoes temporariamente indisponiveis."},
                        status_code=503, media_type="application/problem+json")


@app.get("/health")
def health():
    return {"status": "ok", "service": "notification"}


@app.get("/health/ready")
def ready(request: Request):
    with request.app.state.engine.connect() as db:
        db.execute(text("SELECT 1 FROM notification_settings"))
    if not all(thread.is_alive() for thread in request.app.state.workers.threads):
        logger.error("Worker Notification encerrado inesperadamente")
        raise HTTPException(503, "Worker de notificacoes indisponivel.")
    return {"status": "ok", "service": "notification",
            "streamConnected": request.app.state.workers.connected.is_set()}
