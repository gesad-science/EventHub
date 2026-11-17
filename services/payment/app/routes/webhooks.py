import logging

from fastapi import APIRouter, Request
from pydantic import ValidationError

from ..problem import PROBLEM_SCHEMA, Problem
from ..provider import SIGNATURE_HEADER, InvalidSignature, verify_signature
from ..schemas import ProviderEvent, WebhookAck

router = APIRouter(tags=["webhooks"])
log = logging.getLogger(__name__)


@router.post(
    "/webhooks/provider",
    response_model=WebhookAck,
    summary="Webhook do provedor de pagamento (sem JWT; autenticado por HMAC)",
    responses={400: PROBLEM_SCHEMA, 401: PROBLEM_SCHEMA},
)
async def provider_webhook(request: Request):
    """Recebe `checkout.approved` / `checkout.declined`. O header `Provider-Signature: t=<unix>,v1=<hex>`
    é o HMAC-SHA256 de `<t>.<corpo>` com o segredo compartilhado. Entregas repetidas (mesmo `id`)
    são ignoradas."""
    body = await request.body()
    settings = request.app.state.settings
    try:
        verify_signature(
            settings.provider_webhook_secret,
            request.headers.get(SIGNATURE_HEADER),
            body,
            settings.webhook_tolerance_seconds,
        )
    except InvalidSignature as err:
        log.warning("webhook rejeitado: %s", err)
        raise Problem(401, "Unauthorized", str(err)) from err
    try:
        event = ProviderEvent.model_validate_json(body)
    except ValidationError as err:
        raise Problem(400, "Bad Request", "payload do webhook inválido") from err
    outcome = await request.app.state.service.handle_webhook(event)
    return WebhookAck(outcome=outcome)
