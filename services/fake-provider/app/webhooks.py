"""Entrega do webhook: assinado com HMAC-SHA256 e com retry exponencial, como um provedor real."""

import asyncio
import hashlib
import hmac
import json
import logging
import time

import httpx

from .config import Settings
from .store import Checkout, new_id, now

log = logging.getLogger(__name__)

SIGNATURE_HEADER = "Provider-Signature"


def sign(secret: str, body: bytes, timestamp: int) -> str:
    digest = hmac.new(secret.encode(), f"{timestamp}.".encode() + body, hashlib.sha256).hexdigest()
    return f"t={timestamp},v1={digest}"


def checkout_event(checkout: Checkout) -> dict:
    return {
        "id": new_id("evt"),
        "type": f"checkout.{checkout.status}",
        "createdAt": now().isoformat(),
        "data": {
            "checkoutId": checkout.id,
            "reference": checkout.reference,
            "status": checkout.status,
            "reason": checkout.reason,
            "amountCents": checkout.amount_cents,
            "currency": checkout.currency,
            "cardLast4": checkout.card_last4,
        },
    }


class WebhookSender:
    def __init__(self, settings: Settings, transport: httpx.AsyncBaseTransport | None = None):
        self._settings = settings
        self._http = httpx.AsyncClient(timeout=settings.webhook_timeout_seconds, transport=transport)
        self._tasks: set[asyncio.Task] = set()

    def send(self, event: dict) -> None:
        task = asyncio.create_task(self._deliver(event))
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    async def _deliver(self, event: dict) -> None:
        # O mesmo id em todas as tentativas: o Payment deduplica por ele.
        body = json.dumps(event).encode()
        attempts = self._settings.webhook_max_attempts
        for attempt in range(1, attempts + 1):
            signature = sign(self._settings.provider_webhook_secret, body, int(time.time()))
            try:
                response = await self._http.post(
                    self._settings.webhook_url,
                    content=body,
                    headers={"content-type": "application/json", SIGNATURE_HEADER: signature},
                )
                if response.status_code < 300:
                    log.info("webhook %s %s entregue (tentativa %d)", event["type"], event["id"], attempt)
                    return
                log.warning("webhook %s: HTTP %d (tentativa %d/%d)", event["id"], response.status_code, attempt, attempts)
            except httpx.HTTPError as err:
                log.warning("webhook %s: %s (tentativa %d/%d)", event["id"], err.__class__.__name__, attempt, attempts)
            if attempt < attempts:
                await asyncio.sleep(min(2 ** (attempt - 1), 30))
        log.error("webhook %s não entregue após %d tentativas", event["id"], attempts)

    async def drain(self) -> None:
        while self._tasks:
            await asyncio.gather(*list(self._tasks), return_exceptions=True)

    async def aclose(self) -> None:
        for task in list(self._tasks):
            task.cancel()
        await asyncio.gather(*self._tasks, return_exceptions=True)
        await self._http.aclose()
