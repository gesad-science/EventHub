import json
import random

import httpx
import pytest

from app.config import Mode, Settings
from app.decision import InvalidCard, decide
from app.main import create_app
from app.webhooks import sign

API_KEY = "test-key"
SECRET = "test-secret"
AUTH = {"authorization": f"Bearer {API_KEY}"}


def make_settings(**overrides) -> Settings:
    return Settings(
        provider_api_key=API_KEY,
        provider_webhook_secret=SECRET,
        webhook_url="http://payment.test/webhooks/provider",
        public_url="http://gateway.test",
        webhook_max_attempts=3,
        **overrides,
    )


class Harness:
    def __init__(self, **settings):
        self.webhooks: list[httpx.Request] = []
        self.fail_next = 0

        def handler(request: httpx.Request) -> httpx.Response:
            self.webhooks.append(request)
            if self.fail_next:
                self.fail_next -= 1
                return httpx.Response(503)
            return httpx.Response(200, json={"received": True})

        self.app = create_app(make_settings(**settings), webhook_transport=httpx.MockTransport(handler),
                              rng=random.Random(1))
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url="http://provider")

    async def create(self, key: str | None = "pay-1", **body) -> httpx.Response:
        payload = {"reference": "pay-1", "amountCents": 8990, "currency": "BRL", "description": "Workshop",
                   "returnUrl": "http://front.test/app/inscricoes"} | body
        headers = AUTH | ({"idempotency-key": key} if key else {})
        return await self.client.post("/v1/checkouts", json=payload, headers=headers)


@pytest.fixture
async def h():
    harness = Harness()
    yield harness
    await harness.client.aclose()


def test_decide_by_card_number():
    assert decide(Mode.CARD, "4242 4242 4242 4242").status == "approved"
    declined = decide(Mode.CARD, "1111-1111-1111-1111")
    assert (declined.status, declined.reason) == ("declined", "card_declined")
    with pytest.raises(InvalidCard):
        decide(Mode.CARD, "5555 5555 5555 4444")
    with pytest.raises(InvalidCard):
        decide(Mode.CARD, "abc")


def test_modes_override_card():
    assert decide(Mode.DECLINE, "4242424242424242").status == "declined"
    assert decide(Mode.APPROVE, "1111111111111111").status == "approved"
    assert decide(Mode.TIMEOUT, "4242424242424242").status == "processing"
    assert {decide(Mode.RANDOM, "4242424242424242", random.Random(i)).status for i in range(20)} == {
        "approved", "declined"}


async def test_api_requires_key(h: Harness):
    response = await h.client.post("/v1/checkouts", json={})
    assert response.status_code == 401


async def test_create_is_idempotent(h: Harness):
    first = await h.create()
    assert first.status_code == 201
    body = first.json()
    assert body["status"] == "open"
    assert body["url"] == f"http://gateway.test/provider/checkout/{body['id']}"
    again = await h.create()
    assert again.status_code == 200
    assert again.json()["id"] == body["id"]
    other = await h.create(key="pay-2")
    assert other.json()["id"] != body["id"]


async def test_approved_payment_sends_signed_webhook(h: Harness):
    checkout = (await h.create()).json()
    response = await h.client.post(f"/provider/checkout/{checkout['id']}/pay", json={"cardNumber": "4242 4242 4242 4242"})
    assert response.json()["status"] == "approved"
    await h.app.state.sender.drain()

    assert len(h.webhooks) == 1
    request = h.webhooks[0]
    event = json.loads(request.content)
    assert event["type"] == "checkout.approved"
    assert event["data"]["reference"] == "pay-1"
    assert event["data"]["cardLast4"] == "4242"
    timestamp = int(request.headers["provider-signature"].split(",")[0][2:])
    assert request.headers["provider-signature"] == sign(SECRET, request.content, timestamp)

    # Não dá para pagar duas vezes.
    again = await h.client.post(f"/provider/checkout/{checkout['id']}/pay", json={"cardNumber": "4242424242424242"})
    assert again.status_code == 409


async def test_declined_card(h: Harness):
    checkout = (await h.create()).json()
    response = await h.client.post(f"/provider/checkout/{checkout['id']}/pay", json={"cardNumber": "1111111111111111"})
    assert response.json() == {"status": "declined", "reason": "card_declined",
                               "returnUrl": "http://front.test/app/inscricoes"}
    await h.app.state.sender.drain()
    assert json.loads(h.webhooks[0].content)["type"] == "checkout.declined"


async def test_unknown_card_keeps_checkout_open(h: Harness):
    checkout = (await h.create()).json()
    response = await h.client.post(f"/provider/checkout/{checkout['id']}/pay", json={"cardNumber": "4000000000000002"})
    assert response.status_code == 422
    status = (await h.client.get(f"/v1/checkouts/{checkout['id']}", headers=AUTH)).json()["status"]
    assert status == "open"


async def test_webhook_is_retried_with_same_event_id(h: Harness, monkeypatch):
    async def no_sleep(_):
        return None

    monkeypatch.setattr("app.webhooks.asyncio.sleep", no_sleep)
    h.fail_next = 2
    checkout = (await h.create()).json()
    await h.client.post(f"/provider/checkout/{checkout['id']}/pay", json={"cardNumber": "4242424242424242"})
    await h.app.state.sender.drain()
    assert len(h.webhooks) == 3
    assert len({json.loads(r.content)["id"] for r in h.webhooks}) == 1


async def test_timeout_mode_never_sends_webhook():
    h = Harness(provider_mode="timeout")
    checkout = (await h.create()).json()
    response = await h.client.post(f"/provider/checkout/{checkout['id']}/pay", json={"cardNumber": "4242424242424242"})
    assert response.json()["status"] == "processing"
    await h.app.state.sender.drain()
    assert h.webhooks == []
    cancelled = await h.client.post(f"/v1/checkouts/{checkout['id']}/cancel", headers=AUTH)
    assert cancelled.json()["status"] == "cancelled"
    await h.client.aclose()


async def test_cancel_and_refund(h: Harness):
    open_checkout = (await h.create()).json()
    cancelled = await h.client.post(f"/v1/checkouts/{open_checkout['id']}/cancel", headers=AUTH)
    assert cancelled.status_code == 200 and cancelled.json()["status"] == "cancelled"
    assert (await h.client.post(f"/v1/checkouts/{open_checkout['id']}/cancel", headers=AUTH)).status_code == 200
    pay = await h.client.post(f"/provider/checkout/{open_checkout['id']}/pay", json={"cardNumber": "4242424242424242"})
    assert pay.status_code == 409

    paid = (await h.create(key="pay-2", reference="pay-2")).json()
    await h.client.post(f"/provider/checkout/{paid['id']}/pay", json={"cardNumber": "4242424242424242"})
    conflict = await h.client.post(f"/v1/checkouts/{paid['id']}/cancel", headers=AUTH)
    assert conflict.status_code == 409 and conflict.json()["status"] == "approved"

    refund = await h.client.post(f"/v1/checkouts/{paid['id']}/refund", headers=AUTH)
    assert refund.status_code == 200
    again = await h.client.post(f"/v1/checkouts/{paid['id']}/refund", headers=AUTH)
    assert again.json()["refundId"] == refund.json()["refundId"]
    assert (await h.client.post(f"/v1/checkouts/{open_checkout['id']}/refund", headers=AUTH)).status_code == 409


async def test_hosted_page_form_flow(h: Harness):
    checkout = (await h.create(description="<script>x</script>")).json()
    page = await h.client.get(f"/provider/checkout/{checkout['id']}")
    assert page.status_code == 200
    assert "R$ 89,90" in page.text
    assert "<script>x</script>" not in page.text and "&lt;script&gt;" in page.text

    invalid = await h.client.post(f"/provider/checkout/{checkout['id']}", content="card_number=123",
                                  headers={"content-type": "application/x-www-form-urlencoded"})
    assert invalid.status_code == 422 and "inválido" in invalid.text

    ok = await h.client.post(f"/provider/checkout/{checkout['id']}", content="card_number=4242+4242+4242+4242&holder=Ana",
                             headers={"content-type": "application/x-www-form-urlencoded"})
    assert ok.status_code == 200 and "Pagamento aprovado" in ok.text
    assert 'href="http://front.test/app/inscricoes"' in ok.text
    assert (await h.client.get("/provider/checkout/chk_nao_existe")).status_code == 404
