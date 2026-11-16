import json
import os
import re
import uuid

import httpx
import pytest

from app.config import Settings
from app.db import create_pool, migrate
from app.main import build_app
from app.provider import ProviderClient
from app.service import PaymentService

DATABASE_URL = os.environ.get("TEST_DATABASE_URL")
SECRET = "webhook-secret"


class FakeProvider:
    """Provedor em memória via httpx.MockTransport (o serviço real fica em services/fake-provider)."""

    def __init__(self):
        self.checkouts: dict[str, dict] = {}
        self.keys: dict[str, str] = {}
        self.down = False
        self.calls: list[tuple[str, str]] = []

    def set_status(self, checkout_id: str, status: str, reason: str | None = None) -> None:
        self.checkouts[checkout_id].update(status=status, reason=reason, cardLast4="4242")

    def handler(self, request: httpx.Request) -> httpx.Response:
        self.calls.append((request.method, request.url.path))
        if self.down:
            raise httpx.ConnectError("provedor fora do ar", request=request)
        assert request.headers["authorization"] == "Bearer provider-key"
        if request.method == "POST" and request.url.path == "/v1/checkouts":
            key = request.headers["idempotency-key"]
            if key in self.keys:
                return httpx.Response(200, json=self.checkouts[self.keys[key]])
            body = json.loads(request.content)
            checkout_id = f"chk_{len(self.checkouts) + 1}"
            self.checkouts[checkout_id] = {
                "id": checkout_id,
                "url": f"http://gateway.test/provider/checkout/{checkout_id}",
                "status": "open",
                "reference": body["reference"],
                "amountCents": body["amountCents"],
                "returnUrl": body["returnUrl"],
            }
            self.keys[key] = checkout_id
            return httpx.Response(201, json=self.checkouts[checkout_id])

        match = re.fullmatch(r"/v1/checkouts/([^/]+)(?:/(cancel|refund))?", request.url.path)
        checkout = self.checkouts.get(match.group(1)) if match else None
        if checkout is None:
            return httpx.Response(404, json={"error": "not_found"})
        operation = match.group(2)
        if operation == "cancel":
            if checkout["status"] in ("approved", "declined", "refunded"):
                return httpx.Response(409, json=checkout)
            checkout["status"] = "cancelled"
        elif operation == "refund":
            if checkout["status"] == "approved":
                checkout.update(status="refunded", refundId=f"re_{checkout['id']}")
            elif checkout["status"] != "refunded":
                return httpx.Response(409, json={"error": "not_refundable"})
            return httpx.Response(200, json={"refundId": checkout["refundId"], "status": "refunded"})
        return httpx.Response(200, json=checkout)


@pytest.fixture
def settings() -> Settings:
    return Settings(
        database_url=DATABASE_URL or "postgresql://unused",
        provider_api_url="http://provider.test",
        provider_api_key="provider-key",
        provider_webhook_secret=SECRET,
        checkout_return_url="http://front.test/app/pagamentos/{registrationId}",
    )


@pytest.fixture
async def pool():
    if not DATABASE_URL:
        pytest.skip("defina TEST_DATABASE_URL para rodar os testes com banco")
    pool = await create_pool(DATABASE_URL)
    await migrate(pool)
    await pool.execute("TRUNCATE payments, outbox, processed_events")
    yield pool
    await pool.close()


@pytest.fixture
def provider() -> FakeProvider:
    return FakeProvider()


@pytest.fixture
async def service(pool, provider, settings):
    client = ProviderClient(settings.provider_api_url, settings.provider_api_key, 1.0,
                            transport=httpx.MockTransport(provider.handler))
    yield PaymentService(pool, client, settings)
    await client.aclose()


@pytest.fixture
async def client(service, pool, settings):
    app = build_app(settings)
    app.state.service, app.state.pool = service, pool
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://payment") as http:
        yield http


def new_payment_body(**overrides) -> dict:
    return {
        "registrationId": str(uuid.uuid4()),
        "userId": str(uuid.uuid4()),
        "amountCents": 8990,
        "activityId": "act-1",
        "eventId": "evt-1",
        "orgId": "00000000-0000-4000-8000-000000000001",
        "description": "Workshop de Kubernetes",
    } | overrides


def identity(user_id: str, roles: str = "participant", org_id: str | None = None) -> dict:
    headers = {"x-user-id": user_id, "x-user-roles": roles}
    if org_id:
        headers["x-org-id"] = org_id
    return headers
