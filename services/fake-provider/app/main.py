import asyncio
import hmac
import logging
import random
from contextlib import asynccontextmanager
from datetime import timedelta
from typing import Annotated
from urllib.parse import parse_qs

from fastapi import APIRouter, Depends, FastAPI, Header, Request
from fastapi.responses import HTMLResponse, JSONResponse
from pydantic import AwareDatetime, BaseModel, Field, HttpUrl

from .config import Settings
from .decision import InvalidCard, decide
from .pages import checkout_page, not_found_page, status_page
from .store import Checkout, Store, new_id, now
from .webhooks import WebhookSender, checkout_event

log = logging.getLogger("app")


class ApiError(Exception):
    def __init__(self, status: int, error: str, message: str, body: dict | None = None):
        self.status, self.error, self.message, self.body = status, error, message, body


class CreateCheckout(BaseModel):
    reference: str = Field(min_length=1, max_length=100)
    amountCents: int = Field(gt=0)
    currency: str = Field("BRL", pattern=r"^[A-Z]{3}$")
    description: str | None = Field(None, max_length=200)
    returnUrl: HttpUrl
    expiresAt: AwareDatetime | None = None


class PayRequest(BaseModel):
    cardNumber: str = Field(max_length=32)
    holderName: str | None = Field(None, max_length=100)


class _SkipHealthLogs(logging.Filter):
    def filter(self, record: logging.LogRecord) -> bool:
        return "/health" not in record.getMessage()


def create_app(
    settings: Settings | None = None,
    *,
    webhook_transport=None,
    rng: random.Random | None = None,
) -> FastAPI:
    settings = settings or Settings()
    logging.basicConfig(level=settings.log_level.upper(), format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    logging.getLogger("uvicorn.access").addFilter(_SkipHealthLogs())
    store = Store()
    sender = WebhookSender(settings, transport=webhook_transport)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        log.info("provedor simulado no modo %s; webhook em %s", settings.provider_mode, settings.webhook_url)
        yield
        await sender.aclose()

    app = FastAPI(
        title="EventHub Fake Provider",
        version="0.1.0",
        description="Provedor de pagamento simulado (sistema externo): checkout hospedado e webhook assinado.",
        docs_url="/docs",
        redoc_url=None,
        lifespan=lifespan,
    )
    app.state.settings, app.state.store, app.state.sender = settings, store, sender

    @app.exception_handler(ApiError)
    async def _api_error(_: Request, exc: ApiError):
        return JSONResponse(exc.body or {"error": exc.error, "message": exc.message}, status_code=exc.status)

    def require_api_key(authorization: Annotated[str | None, Header()] = None) -> None:
        if not authorization or not hmac.compare_digest(authorization, f"Bearer {settings.provider_api_key}"):
            raise ApiError(401, "unauthorized", "API key inválida")

    async def latency() -> None:
        if settings.provider_latency_ms:
            await asyncio.sleep(settings.provider_latency_ms / 1000)

    def find(checkout_id: str) -> Checkout:
        checkout = store.get(checkout_id)
        if checkout is None:
            raise ApiError(404, "not_found", "checkout não encontrado")
        return checkout

    def as_json(checkout: Checkout) -> dict:
        return checkout.to_json(settings.public_url)

    @app.get("/health", include_in_schema=False)
    async def health():
        return {"status": "ok", "mode": settings.provider_mode}

    # ---------- API usada pelo Payment (interna, com API key) ----------

    api = APIRouter(prefix="/v1", tags=["api"], dependencies=[Depends(require_api_key)])

    @api.post("/checkouts", status_code=201)
    async def create_checkout(
        body: CreateCheckout, idempotency_key: Annotated[str | None, Header(max_length=100)] = None
    ):
        await latency()
        async with store.lock:
            if idempotency_key and idempotency_key in store.by_idempotency_key:
                existing = store.checkouts[store.by_idempotency_key[idempotency_key]]
                return JSONResponse(as_json(existing), status_code=200)
            checkout = Checkout(
                id=new_id("chk"),
                reference=body.reference,
                amount_cents=body.amountCents,
                currency=body.currency,
                description=body.description,
                return_url=str(body.returnUrl),
                expires_at=body.expiresAt or now() + timedelta(minutes=30),
            )
            store.add(checkout, idempotency_key)
        log.info("checkout %s criado (ref %s, %d centavos)", checkout.id, checkout.reference, checkout.amount_cents)
        return as_json(checkout)

    @api.get("/checkouts/{checkout_id}")
    async def get_checkout(checkout_id: str):
        await latency()
        return as_json(find(checkout_id))

    @api.post("/checkouts/{checkout_id}/cancel")
    async def cancel_checkout(checkout_id: str):
        await latency()
        async with store.lock:
            checkout = find(checkout_id)
            if checkout.status in ("open", "processing"):
                checkout.status = "cancelled"
                log.info("checkout %s cancelado", checkout.id)
            elif checkout.status not in ("cancelled", "expired"):
                # Já foi pago/recusado: devolve o estado para o Payment decidir.
                raise ApiError(409, "not_cancellable", "checkout já finalizado", as_json(checkout))
        return as_json(checkout)

    @api.post("/checkouts/{checkout_id}/refund")
    async def refund_checkout(checkout_id: str):
        await latency()
        async with store.lock:
            checkout = find(checkout_id)
            if checkout.status == "approved":
                checkout.status = "refunded"
                checkout.refund_id = new_id("re")
                log.info("checkout %s estornado (%s)", checkout.id, checkout.refund_id)
            elif checkout.status != "refunded":
                raise ApiError(409, "not_refundable", f"checkout em {checkout.status} não pode ser estornado")
        return {"refundId": checkout.refund_id, "checkoutId": checkout.id, "status": checkout.status,
                "amountCents": checkout.amount_cents}

    app.include_router(api)

    # ---------- checkout hospedado (público, aberto pelo navegador do participante) ----------

    async def pay(checkout_id: str, card_number: str) -> Checkout:
        async with store.lock:
            checkout = find(checkout_id)
            if checkout.status != "open":
                raise ApiError(409, "not_payable", f"checkout em {checkout.status}", as_json(checkout))
            decision = decide(settings.provider_mode, card_number, rng)
            checkout.status, checkout.reason = decision.status, decision.reason
            checkout.card_last4 = "".join(ch for ch in card_number if ch.isdigit())[-4:]
        log.info("checkout %s: %s (cartão final %s)", checkout.id, checkout.status, checkout.card_last4)
        if checkout.status in ("approved", "declined"):
            sender.send(checkout_event(checkout))
        # "processing" (modo timeout): nenhum webhook é enviado; o Payment/Registration expiram a reserva.
        return checkout

    hosted = APIRouter(prefix="/provider/checkout", tags=["checkout hospedado"])

    @hosted.get("/{checkout_id}", response_class=HTMLResponse)
    async def checkout_form(checkout_id: str):
        checkout = store.get(checkout_id)
        if checkout is None:
            return HTMLResponse(not_found_page(), status_code=404)
        return HTMLResponse(checkout_page(checkout) if checkout.status == "open" else status_page(checkout))

    @hosted.post("/{checkout_id}", response_class=HTMLResponse)
    async def checkout_submit(checkout_id: str, request: Request):
        form = parse_qs((await request.body()).decode(errors="replace"))
        card_number = form.get("card_number", [""])[0][:32]
        holder = form.get("holder", [""])[0][:100]
        try:
            checkout = await pay(checkout_id, card_number)
        except InvalidCard as err:
            return HTMLResponse(checkout_page(find(checkout_id), error=str(err), card_number=card_number, holder=holder),
                                status_code=422)
        except ApiError as err:
            if err.status == 404:
                return HTMLResponse(not_found_page(), status_code=404)
            return HTMLResponse(status_page(find(checkout_id)), status_code=err.status)
        return HTMLResponse(status_page(checkout))

    @hosted.post("/{checkout_id}/pay")
    async def checkout_pay_json(checkout_id: str, body: PayRequest):
        """Mesma coisa que o formulário, em JSON (para scripts e testes)."""
        try:
            checkout = await pay(checkout_id, body.cardNumber)
        except InvalidCard as err:
            raise ApiError(422, "invalid_card", str(err)) from err
        return {"status": checkout.status, "reason": checkout.reason, "returnUrl": checkout.return_url}

    app.include_router(hosted)
    return app
