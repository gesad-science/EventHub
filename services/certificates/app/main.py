import logging
from collections.abc import Callable
from contextlib import asynccontextmanager
from http import HTTPStatus

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.openapi.utils import get_openapi
from fastapi.responses import JSONResponse
from sqlalchemy import text
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.api import routes
from app.config import settings
from app.container import Container
from app.errors import DomainError
from app.messaging.envelope import TRACEPARENT, traceparent_context

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
logging.getLogger("pika").setLevel(logging.WARNING)
PROBLEM_JSON = "application/problem+json"


def problem(status: int, detail: str, errors: list | None = None, headers=None) -> JSONResponse:
    body = {"type": "about:blank", "title": HTTPStatus(status).phrase, "status": status, "detail": detail}
    if errors:
        body["errors"] = errors
    return JSONResponse(body, status_code=status, headers=headers, media_type=PROBLEM_JSON)


def create_app(container_factory: Callable[[], Container] = lambda: Container.build(settings)) -> FastAPI:
    @asynccontextmanager
    async def lifespan(app: FastAPI):
        # O schema é criado pelo Alembic antes do uvicorn subir (ver Dockerfile).
        container = container_factory()
        app.state.container = container
        container.start()
        try:
            yield
        finally:
            container.stop()

    app = FastAPI(
        title="EventHub — Certificados",
        description="Emissão, consulta e validação pública de certificados (RF10, RN06).",
        version="0.1.0",
        lifespan=lifespan,
        docs_url="/certificates/docs",
        redoc_url=None,
        openapi_url="/certificates/openapi.json",
    )
    app.include_router(routes.router)
    app.include_router(routes.public)

    def openapi():
        if app.openapi_schema is None:
            schema = get_openapi(title=app.title, version=app.version, description=app.description,
                                 routes=app.routes)
            schema.setdefault("components", {}).setdefault("securitySchemes", {})["BearerAuth"] = {
                "type": "http", "scheme": "bearer", "bearerFormat": "JWT"}
            for path, operations in schema["paths"].items():
                if path.startswith(routes.router.prefix):
                    for operation in operations.values():
                        operation["security"] = [{"BearerAuth": []}]
            app.openapi_schema = schema
        return app.openapi_schema

    app.openapi = openapi

    @app.middleware("http")
    async def capture_traceparent(request: Request, call_next):
        value = request.headers.get("traceparent")
        token = traceparent_context.set(value if value and TRACEPARENT.fullmatch(value) else None)
        try:
            return await call_next(request)
        finally:
            traceparent_context.reset(token)

    @app.exception_handler(DomainError)
    async def domain_problem(_: Request, exc: DomainError):
        return problem(exc.status_code, exc.detail, exc.errors or None)

    @app.exception_handler(StarletteHTTPException)
    async def http_problem(_: Request, exc: StarletteHTTPException):
        return problem(exc.status_code, str(exc.detail), headers=exc.headers)

    @app.exception_handler(RequestValidationError)
    async def validation_problem(_: Request, exc: RequestValidationError):
        errors = [{"loc": e["loc"], "msg": e["msg"], "type": e["type"]} for e in exc.errors()]
        return problem(422, "Requisição inválida", errors)

    @app.get("/health", tags=["Infra"])
    def health():
        return {"status": "ok", "service": "certificates"}

    @app.get("/health/ready", tags=["Infra"])
    def ready(request: Request):
        with request.app.state.container.engine.connect() as connection:
            connection.execute(text("SELECT 1"))
        return {"status": "ok", "service": "certificates"}

    return app


app = create_app()
