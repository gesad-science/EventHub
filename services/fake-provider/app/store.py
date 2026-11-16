"""Estado do provedor simulado. Fica em memória de propósito: é um sistema externo de mentira, roda
com uma réplica só e perder os checkouts num restart é aceitável (o Payment reconcilia/expira)."""

import asyncio
import secrets
from dataclasses import dataclass, field
from datetime import UTC, datetime

FINAL_STATUSES = frozenset({"approved", "declined", "cancelled", "expired", "refunded"})


def now() -> datetime:
    return datetime.now(UTC)


@dataclass
class Checkout:
    id: str
    reference: str
    amount_cents: int
    currency: str
    description: str | None
    return_url: str
    expires_at: datetime
    created_at: datetime = field(default_factory=now)
    # open -> processing | approved | declined | cancelled | expired; approved -> refunded
    status: str = "open"
    reason: str | None = None
    card_last4: str | None = None
    refund_id: str | None = None

    def to_json(self, public_url: str) -> dict:
        return {
            "id": self.id,
            "url": f"{public_url}/provider/checkout/{self.id}",
            "status": self.status,
            "reference": self.reference,
            "amountCents": self.amount_cents,
            "currency": self.currency,
            "description": self.description,
            "reason": self.reason,
            "cardLast4": self.card_last4,
            "refundId": self.refund_id,
            "expiresAt": self.expires_at.isoformat(),
            "createdAt": self.created_at.isoformat(),
        }


class Store:
    def __init__(self) -> None:
        self.checkouts: dict[str, Checkout] = {}
        self.by_idempotency_key: dict[str, str] = {}
        # Uma réplica, um event loop: o lock serializa as mudanças de estado (pagar x cancelar x estornar).
        self.lock = asyncio.Lock()

    def get(self, checkout_id: str) -> Checkout | None:
        checkout = self.checkouts.get(checkout_id)
        if checkout and checkout.status == "open" and now() >= checkout.expires_at:
            checkout.status = "expired"
        return checkout

    def add(self, checkout: Checkout, idempotency_key: str | None) -> None:
        self.checkouts[checkout.id] = checkout
        if idempotency_key:
            self.by_idempotency_key[idempotency_key] = checkout.id


def new_id(prefix: str) -> str:
    return f"{prefix}_{secrets.token_hex(12)}"
