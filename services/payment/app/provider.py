"""Integração com o provedor de pagamento (API de checkout) e verificação do webhook assinado."""

import hashlib
import hmac
import time
from dataclasses import dataclass
from datetime import datetime

import httpx

SIGNATURE_HEADER = "Provider-Signature"


class ProviderUnavailable(Exception):
    """Provedor fora do ar, lento demais ou respondendo com erro inesperado."""


@dataclass(frozen=True)
class Checkout:
    id: str
    url: str
    status: str
    reason: str | None = None
    card_last4: str | None = None

    @property
    def approved(self) -> bool:
        return self.status in ("approved", "refunded")

    @property
    def declined(self) -> bool:
        return self.status == "declined"

    @classmethod
    def from_json(cls, data: dict) -> "Checkout":
        return cls(
            id=data["id"],
            url=data["url"],
            status=data["status"],
            reason=data.get("reason"),
            card_last4=data.get("cardLast4"),
        )


class ProviderClient:
    def __init__(self, base_url: str, api_key: str, timeout: float, transport: httpx.AsyncBaseTransport | None = None):
        self._http = httpx.AsyncClient(
            base_url=base_url,
            timeout=timeout,
            transport=transport,
            headers={"authorization": f"Bearer {api_key}"},
        )

    async def aclose(self) -> None:
        await self._http.aclose()

    async def _request(self, method: str, path: str, *, ok: tuple[int, ...] = (200, 201), **kwargs) -> httpx.Response:
        try:
            response = await self._http.request(method, path, **kwargs)
        except httpx.HTTPError as err:
            raise ProviderUnavailable(f"{method} {path}: {err.__class__.__name__}") from err
        if response.status_code not in ok:
            raise ProviderUnavailable(f"{method} {path}: HTTP {response.status_code}")
        return response

    async def create_checkout(
        self,
        *,
        idempotency_key: str,
        reference: str,
        amount_cents: int,
        currency: str,
        description: str | None,
        return_url: str,
        expires_at: datetime,
    ) -> Checkout:
        response = await self._request(
            "POST",
            "/v1/checkouts",
            headers={"idempotency-key": idempotency_key},
            json={
                "reference": reference,
                "amountCents": amount_cents,
                "currency": currency,
                "description": description,
                "returnUrl": return_url,
                "expiresAt": expires_at.isoformat(),
            },
        )
        return Checkout.from_json(response.json())

    async def get_checkout(self, checkout_id: str) -> Checkout | None:
        response = await self._request("GET", f"/v1/checkouts/{checkout_id}", ok=(200, 404))
        return None if response.status_code == 404 else Checkout.from_json(response.json())

    async def cancel_checkout(self, checkout_id: str) -> Checkout | None:
        """Cancela o checkout. 409 = já foi pago/recusado; devolve o estado atual para quem chamou decidir."""
        response = await self._request("POST", f"/v1/checkouts/{checkout_id}/cancel", ok=(200, 404, 409))
        return None if response.status_code == 404 else Checkout.from_json(response.json())

    async def refund(self, checkout_id: str, *, idempotency_key: str) -> str:
        response = await self._request(
            "POST", f"/v1/checkouts/{checkout_id}/refund", headers={"idempotency-key": idempotency_key}
        )
        return response.json()["refundId"]


class InvalidSignature(Exception):
    pass


def sign(secret: str, body: bytes, timestamp: int) -> str:
    digest = hmac.new(secret.encode(), f"{timestamp}.".encode() + body, hashlib.sha256).hexdigest()
    return f"t={timestamp},v1={digest}"


def verify_signature(secret: str, header: str | None, body: bytes, tolerance: int, now: float | None = None) -> None:
    """Formato `t=<unix>,v1=<hex>`: HMAC-SHA256 de `<t>.<corpo>`. O timestamp limita replay."""
    if not header:
        raise InvalidSignature("assinatura ausente")
    parts = dict(item.split("=", 1) for item in header.split(",") if "=" in item)
    try:
        timestamp = int(parts["t"])
        received = parts["v1"]
    except (KeyError, ValueError):
        raise InvalidSignature("assinatura malformada") from None
    if abs((now if now is not None else time.time()) - timestamp) > tolerance:
        raise InvalidSignature("timestamp fora da janela de tolerância")
    expected = sign(secret, body, timestamp).split("v1=", 1)[1]
    if not hmac.compare_digest(expected, received):
        raise InvalidSignature("assinatura não confere")
