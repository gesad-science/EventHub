import asyncio
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI

from .broker import Broker
from .config import Settings
from .db import PaymentStore
from .outbox import run_relay
from .problem import register_problem_handlers
from .provider import ProviderClient
from .routes import health, payments, webhooks
from .service import PaymentService

log = logging.getLogger("app")


class _SkipHealthLogs(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        return "/health" not in record.getMessage()


def build_app(settings: Settings, lifespan=None) -> FastAPI:
    app = FastAPI(
        title="EventHub Payment",
        version="0.1.0",
        description="Cobranças das atividades pagas, integração com o provedor e webhook (RF07).",
        # Sob /payments para o OpenAPI ser alcançável pelo gateway.
        docs_url="/payments/docs",
        openapi_url="/payments/openapi.json",
        redoc_url=None,
        lifespan=lifespan,
    )
    app.state.settings = settings
    register_problem_handlers(app)
    app.include_router(health.router)
    app.include_router(payments.router)
    app.include_router(webhooks.router)
    return app


async def run_worker(service: PaymentService, wake: asyncio.Event, poll_seconds: float) -> None:
    while True:
        try:
            if await service.sync_once():
                continue
        except Exception:
            log.exception("worker: falha inesperada")
        try:
            await asyncio.wait_for(wake.wait(), timeout=poll_seconds)
        except TimeoutError:
            pass
        wake.clear()


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings()
    logging.basicConfig(level=settings.log_level.upper(), format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    logging.getLogger("uvicorn.access").addFilter(_SkipHealthLogs())
    # Falhas de conexão já aparecem como warning do app.broker e do aio_pika (reconnecting).
    logging.getLogger("aiormq.connection").setLevel(logging.CRITICAL)
    logging.getLogger("httpx").setLevel(logging.WARNING)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        store = PaymentStore(settings.couchdb_url, settings.couchdb_database,
                             settings.couchdb_user, settings.couchdb_password)
        await store.initialize()
        provider = ProviderClient(settings.provider_api_url, settings.provider_api_key, settings.provider_timeout_seconds)
        outbox_wake, worker_wake = asyncio.Event(), asyncio.Event()

        def on_change() -> None:
            outbox_wake.set()
            worker_wake.set()

        service = PaymentService(store, provider, settings, on_change=on_change)
        broker = Broker(settings.rabbitmq_url, settings.exchange, settings.queue, service.handle_registration_event)
        app.state.store, app.state.service, app.state.broker = store, service, broker

        tasks = [
            asyncio.create_task(broker.run(), name="broker"),
            asyncio.create_task(
                run_relay(store, broker.publish, lambda: broker.ready, outbox_wake, settings.outbox_poll_seconds),
                name="outbox-relay",
            ),
            asyncio.create_task(run_worker(service, worker_wake, settings.worker_poll_seconds), name="provider-sync"),
        ]
        try:
            yield
        finally:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            await broker.close()
            await provider.aclose()
            await store.close()

    return build_app(settings, lifespan)
