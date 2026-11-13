import logging
import uuid
from contextlib import asynccontextmanager
from http import HTTPStatus

from fastapi import Depends, FastAPI, Header, HTTPException, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy import create_engine, text
from sqlalchemy.exc import SQLAlchemyError
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.broker import Consumer
from app.config import settings
from app.projection import Projector
from app.repository import DashboardRepository
from app.schemas import Dashboard

logging.basicConfig(level=logging.INFO)
logging.getLogger("pika").setLevel(logging.WARNING)
logger = logging.getLogger("reports.api")


def organization(
    x_user_id: str | None = Header(None, include_in_schema=False),
    x_user_roles: str | None = Header(None, include_in_schema=False),
    x_org_id: str | None = Header(None, include_in_schema=False),
) -> uuid.UUID:
    try:
        uuid.UUID(x_user_id or "")
    except ValueError:
        raise HTTPException(401, "Usuário não autenticado.") from None
    roles = {role.strip() for role in (x_user_roles or "").split(",")}
    if not roles.intersection({"organizer", "staff"}):
        raise HTTPException(403, "Relatórios são restritos a organizadores.")
    try:
        return uuid.UUID(x_org_id or "")
    except ValueError:
        raise HTTPException(403, "Organização inválida.") from None


def create_app(repository: DashboardRepository | None = None) -> FastAPI:
    @asynccontextmanager
    async def lifespan(app: FastAPI):
        engine = create_engine(settings.database_url, pool_pre_ping=True)
        consumer = Consumer(settings, Projector(engine))
        app.state.repository = DashboardRepository(engine)
        app.state.consumer = consumer
        if settings.messaging_enabled:
            consumer.start()
        try:
            yield
        finally:
            if settings.messaging_enabled:
                consumer.stop()
            engine.dispose()

    app = FastAPI(title="EventHub — Reports", version="0.1.0", lifespan=lifespan,
                  docs_url="/reports/docs", openapi_url="/reports/openapi.json", redoc_url=None)
    if repository is not None:
        app.state.repository = repository
        app.state.consumer = None

    @app.exception_handler(StarletteHTTPException)
    async def http_error(_: Request, error: StarletteHTTPException):
        return JSONResponse({
            "type": "about:blank", "status": error.status_code,
            "title": HTTPStatus(error.status_code).phrase, "detail": str(error.detail),
        }, status_code=error.status_code, media_type="application/problem+json")

    @app.exception_handler(RequestValidationError)
    async def validation_error(_: Request, error: RequestValidationError):
        return JSONResponse({
            "type": "about:blank", "status": 422, "title": "Unprocessable Entity",
            "detail": "Requisição inválida.", "errors": [item["msg"] for item in error.errors()],
        }, status_code=422, media_type="application/problem+json")

    @app.exception_handler(SQLAlchemyError)
    async def database_error(_: Request, error: SQLAlchemyError):
        logger.error("Banco de relatórios indisponível", exc_info=error)
        return JSONResponse({
            "type": "about:blank", "status": 503, "title": "Service Unavailable",
            "detail": "Relatórios temporariamente indisponíveis.",
        }, status_code=503, media_type="application/problem+json")

    @app.get("/health")
    def health():
        return {"status": "ok", "service": "reports"}

    @app.get("/health/ready")
    def ready(request: Request):
        with request.app.state.repository.engine.connect() as db:
            db.execute(text("SELECT 1"))
        return {"status": "ok", "service": "reports"}

    @app.get("/api/v1/reports/dashboard", response_model=Dashboard,
             summary="Indicadores por organização; série de 30 dias em UTC",
             openapi_extra={"security": [{"BearerAuth": []}]})
    def dashboard(request: Request, response: Response, org: uuid.UUID = Depends(organization)):
        result = request.app.state.repository.dashboard(org)
        consumer = request.app.state.consumer
        result["streamConnected"] = consumer.connected.is_set() if consumer is not None else False
        response.headers["Cache-Control"] = "no-store"
        return result

    schema = app.openapi()
    schema.setdefault("components", {}).setdefault("securitySchemes", {})["BearerAuth"] = {
        "type": "http", "scheme": "bearer", "bearerFormat": "JWT",
    }
    return app


app = create_app()
