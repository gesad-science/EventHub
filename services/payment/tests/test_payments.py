import asyncio
import json
import time
import uuid
from datetime import UTC, datetime, timedelta

import httpx
import pytest

from app import repo
from app.db import PaymentDocument, PaymentRecord, document_id
from app.domain import Status
from app.outbox import relay_once
from app.provider import sign
from app.service import InvalidEvent

from .conftest import SECRET, identity, new_payment_body


async def create(client, **overrides) -> dict:
    response = await client.post("/payments", json=new_payment_body(**overrides))
    assert response.status_code == 201, response.text
    return response.json()


async def send_webhook(client, provider, payment: dict, approved: bool = True, *, event_id: str | None = None,
                       secret: str = SECRET, timestamp: int | None = None):
    checkout_id = next(c["id"] for c in provider.checkouts.values() if c["reference"] == payment["id"])
    status = "approved" if approved else "declined"
    provider.set_status(checkout_id, status, None if approved else "card_declined")
    body = json.dumps({
        "id": event_id or f"evt_{uuid.uuid4().hex}",
        "type": f"checkout.{status}",
        "data": {"checkoutId": checkout_id, "reference": payment["id"], "status": status,
                 "reason": None if approved else "card_declined", "amountCents": payment["amountCents"],
                 "currency": "BRL", "cardLast4": "4242"},
    }).encode()
    signature = sign(secret, body, timestamp or int(time.time()))
    return await client.post("/webhooks/provider", content=body,
                             headers={"content-type": "application/json", "provider-signature": signature})


def registration_event(fact: str, registration_id: str, event_id: str | None = None) -> dict:
    return {"eventId": event_id or str(uuid.uuid4()), "type": fact, "version": 1,
            "occurredAt": "2026-01-01T00:00:00Z", "traceparent": None,
            "payload": {"registrationId": registration_id}}


async def outbox(store) -> list[dict]:
    documents = await store.view("outbox")
    return sorted([event for document in documents for event in document.outbox], key=lambda event: event["occurredAt"])


async def status_of(store, payment_id: str) -> str:
    return (await store.by_id(uuid.UUID(payment_id))).payment.status


async def make_due(store, payment_id: str) -> None:
    document = await store.by_id(uuid.UUID(payment_id))
    def due(current):
        current.payment.next_sync_at = datetime.now(UTC)
    await store.mutate(document.doc_id, due)


# ---------- criação ----------

async def test_create_returns_checkout_and_is_idempotent(client, provider):
    body = new_payment_body()
    first = await client.post("/payments", json=body)
    assert first.status_code == 201
    payment = first.json()
    assert payment["status"] == "PENDING"
    assert payment["checkoutUrl"].startswith("http://gateway.test/provider/checkout/chk_")
    assert payment["amountCents"] == 8990 and payment["currency"] == "BRL"
    checkout = next(iter(provider.checkouts.values()))
    assert checkout["returnUrl"] == f"http://front.test/app/pagamentos/{body['registrationId']}"

    again = await client.post("/payments", json=body)
    assert again.status_code == 200
    assert again.json()["id"] == payment["id"]
    assert again.json()["checkoutUrl"] == payment["checkoutUrl"]
    assert len(provider.checkouts) == 1

    conflict = await client.post("/payments", json=body | {"amountCents": 100})
    assert conflict.status_code == 409
    assert conflict.headers["content-type"] == "application/problem+json"


async def test_concurrent_creates_produce_one_payment(client, provider, store):
    body = new_payment_body()
    responses = await asyncio.gather(*(client.post("/payments", json=body) for _ in range(10)))
    assert sorted(r.status_code for r in responses) == [200] * 9 + [201]
    assert len({r.json()["id"] for r in responses}) == 1
    assert len(provider.checkouts) == 1
    assert len(await store.view("by_id")) == 1


async def test_provider_down_returns_503_and_retry_recovers(client, provider):
    body = new_payment_body()
    provider.down = True
    failed = await client.post("/payments", json=body)
    assert failed.status_code == 503
    assert failed.headers["content-type"] == "application/problem+json"
    assert failed.headers["retry-after"] == "5"

    provider.down = False
    retried = await client.post("/payments", json=body)
    assert retried.status_code == 200
    assert retried.json()["checkoutUrl"]


async def test_validation_errors_are_problem_json(client):
    response = await client.post("/payments", json={"registrationId": "x", "amountCents": 0})
    assert response.status_code == 422
    problem = response.json()
    assert problem["status"] == 422 and problem["errors"]
    past = await client.post("/payments", json=new_payment_body(expiresAt="2020-01-01T00:00:00Z"))
    assert past.status_code == 422


# ---------- webhook ----------

async def test_approved_webhook_confirms_and_publishes_once(client, provider, store):
    payment = await create(client)
    first = await send_webhook(client, provider, payment, event_id="evt_same")
    assert first.status_code == 200 and first.json()["outcome"] == "CONFIRMED"
    duplicate = await send_webhook(client, provider, payment, event_id="evt_same")
    assert duplicate.json()["outcome"] == "duplicate"

    assert await status_of(store, payment["id"]) == "CONFIRMED"
    events = await outbox(store)
    assert [e["type"] for e in events] == ["payment.confirmed"]
    event = events[0]
    assert set(event) == {"eventId", "type", "version", "occurredAt", "traceparent", "payload"}
    assert event["traceparent"].startswith("00-")
    assert event["payload"]["registrationId"] == payment["registrationId"]
    assert event["payload"]["late"] is False
    assert event["payload"]["amountCents"] == 8990


async def test_traceparent_is_propagated_to_events(client, provider, store, caplog):
    traceparent = "00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01"
    response = await client.post("/payments", json=new_payment_body(), headers={"traceparent": traceparent})
    with caplog.at_level("INFO", logger="app.service"):
        await send_webhook(client, provider, response.json())
    assert (await outbox(store))[0]["traceparent"] == traceparent
    # RQ06: o log da transição tem a inscrição e o trace id, para correlacionar entre serviços.
    registration_id = response.json()["registrationId"]
    assert f"registration={registration_id} trace=0af7651916cd43dd8448eb211c80319c" in caplog.text


async def test_finalized_payment_cannot_be_recreated(client, provider):
    body = new_payment_body()
    payment = (await client.post("/payments", json=body)).json()
    await send_webhook(client, provider, payment, approved=False)
    retry = await client.post("/payments", json=body)
    assert retry.status_code == 409
    assert "DECLINED" in retry.json()["detail"]


async def test_declined_webhook(client, provider, store):
    payment = await create(client)
    response = await send_webhook(client, provider, payment, approved=False)
    assert response.json()["outcome"] == "DECLINED"
    events = await outbox(store)
    assert events[0]["type"] == "payment.declined"
    assert events[0]["payload"]["reason"] == "card_declined"


async def test_webhook_rejects_bad_or_old_signature(client, provider, store):
    payment = await create(client)
    assert (await send_webhook(client, provider, payment, secret="errado")).status_code == 401
    old = await send_webhook(client, provider, payment, timestamp=int(time.time()) - 3600)
    assert old.status_code == 401
    assert await status_of(store, payment["id"]) == "PENDING"


# ---------- eventos do Registration ----------

async def test_expired_registration_then_late_payment(client, service, provider, store):
    payment = await create(client)
    outcome = await service.handle_registration_event(
        registration_event("registration.expired", payment["registrationId"]), "registration.expired")
    assert outcome == "EXPIRED"

    await service.sync_once()  # cancela o checkout no provedor
    checkout = next(iter(provider.checkouts.values()))
    assert checkout["status"] == "cancelled"
    assert (await store.by_id(uuid.UUID(payment["id"]))).payment.provider_action is None

    # Corrida: o usuário pagou antes de o cancelamento chegar ao provedor.
    checkout["status"] = "open"
    response = await send_webhook(client, provider, payment)
    assert response.json()["outcome"] == "CONFIRMED"
    event = (await outbox(store))[0]
    assert event["type"] == "payment.confirmed" and event["payload"]["late"] is True


async def test_cancel_conflict_applies_provider_result(client, service, provider, store):
    payment = await create(client)
    await service.handle_registration_event(
        registration_event("registration.expired", payment["registrationId"]), "registration.expired")
    # Pagou, mas o webhook ainda não chegou: o cancelamento devolve 409 e o worker aplica o resultado.
    provider.set_status(next(iter(provider.checkouts)), "approved")
    await service.sync_once()
    assert await status_of(store, payment["id"]) == "CONFIRMED"
    assert (await outbox(store))[0]["payload"]["late"] is True


async def test_cancelled_registration_paid_later_is_refunded(client, service, provider, store):
    payment = await create(client)
    await service.handle_registration_event(
        registration_event("registration.cancelled", payment["registrationId"]), "registration.cancelled")
    assert await status_of(store, payment["id"]) == "CANCELLED"
    next(iter(provider.checkouts.values()))["status"] = "open"
    await send_webhook(client, provider, payment)
    assert await status_of(store, payment["id"]) == "REFUND_PENDING"
    await service.sync_once()
    assert await status_of(store, payment["id"]) == "REFUNDED"
    assert [e["type"] for e in await outbox(store)] == ["payment.refunded"]


async def test_declined_registration_closes_checkout(client, service, provider, store):
    payment = await create(client)
    outcome = await service.handle_registration_event(
        registration_event("registration.declined", payment["registrationId"]), "registration.declined")
    assert outcome == "CANCELLED"
    await service.sync_once()
    assert next(iter(provider.checkouts.values()))["status"] == "cancelled"
    assert await outbox(store) == []


async def test_refund_requested_with_provider_retry(client, service, provider, store):
    payment = await create(client)
    await send_webhook(client, provider, payment)
    await service.handle_registration_event(
        registration_event("registration.refund_requested", payment["registrationId"]),
        "registration.refund_requested")
    assert await status_of(store, payment["id"]) == "REFUND_PENDING"

    provider.down = True
    await service.sync_once()
    row = (await store.by_id(uuid.UUID(payment["id"]))).payment
    assert (row.status, row.sync_attempts, row.next_sync_at > datetime.now(UTC)) == ("REFUND_PENDING", 1, True)

    provider.down = False
    await make_due(store, payment["id"])
    await service.sync_once()
    assert await status_of(store, payment["id"]) == "REFUNDED"
    refunded = (await outbox(store))[-1]
    assert refunded["type"] == "payment.refunded" and refunded["payload"]["refundId"].startswith("re_")


async def test_duplicate_and_unknown_registration_events(client, service, store):
    payment = await create(client)
    event = registration_event("registration.expired", payment["registrationId"])
    assert await service.handle_registration_event(event, "registration.expired") == "EXPIRED"
    assert await service.handle_registration_event(event, "registration.expired") == "duplicate"
    free = registration_event("registration.cancelled", "inscricao-gratuita")
    assert await service.handle_registration_event(free, "registration.cancelled") == "ignored"
    other = registration_event("registration.created", payment["registrationId"])
    assert await service.handle_registration_event(other, "registration.created") == "ignored"
    with pytest.raises(InvalidEvent):
        await service.handle_registration_event({"type": "registration.expired", "payload": {}}, "")


# ---------- worker: reconciliação e prazo ----------

async def test_reconciliation_recovers_lost_webhook(client, service, provider, store):
    payment = await create(client)
    provider.set_status(next(iter(provider.checkouts)), "approved")  # webhook nunca chegou
    await make_due(store, payment["id"])
    await service.sync_once()
    assert await status_of(store, payment["id"]) == "CONFIRMED"
    assert (await outbox(store))[0]["type"] == "payment.confirmed"


async def test_pending_payment_expires_after_deadline(client, service, provider, store):
    payment = await create(client)
    await make_due(store, payment["id"])
    await service.sync_once()  # ainda no prazo: só reagenda
    assert await status_of(store, payment["id"]) == "PENDING"
    assert (await store.by_id(uuid.UUID(payment["id"]))).payment.next_sync_at > datetime.now(UTC)

    def expire(document):
        document.payment.expires_at = datetime.now(UTC) - timedelta(hours=1)
        document.payment.next_sync_at = datetime.now(UTC)
    await store.mutate(document_id(payment["registrationId"]), expire)
    await service.sync_once()  # expira e agenda o cancelamento
    await service.sync_once()  # cancela no provedor
    assert await status_of(store, payment["id"]) == "EXPIRED"
    assert next(iter(provider.checkouts.values()))["status"] == "cancelled"
    assert await outbox(store) == []


# ---------- leitura e autorização (RN07) ----------

async def test_read_authorization(client):
    org = "00000000-0000-4000-8000-000000000001"
    payment = await create(client, orgId=org)
    owner = identity(payment["userId"])

    assert (await client.get(f"/payments/{payment['id']}")).status_code == 401
    assert (await client.get(f"/payments/{payment['id']}", headers=owner)).status_code == 200
    stranger = identity(str(uuid.uuid4()))
    assert (await client.get(f"/payments/{payment['id']}", headers=stranger)).status_code == 404
    organizer = identity(str(uuid.uuid4()), "organizer", org)
    assert (await client.get(f"/payments/{payment['id']}", headers=organizer)).status_code == 200
    other_org = identity(str(uuid.uuid4()), "organizer", str(uuid.uuid4()))
    assert (await client.get(f"/payments/{payment['id']}", headers=other_org)).status_code == 404
    # X-Org-Id sem papel de organizer/staff não dá acesso.
    participant_with_org = identity(str(uuid.uuid4()), "participant", org)
    assert (await client.get(f"/payments/{payment['id']}", headers=participant_with_org)).status_code == 404

    mine = await client.get("/payments", params={"registrationId": payment["registrationId"]}, headers=owner)
    assert [p["id"] for p in mine.json()] == [payment["id"]]
    assert (await client.get("/payments", headers=stranger)).json() == []
    assert len((await client.get("/payments", params={"status": "PENDING"}, headers=organizer)).json()) == 1


# ---------- outbox ----------

async def test_app_lifespan_starts_without_broker(store, settings):
    from app.main import create_app

    app = create_app(settings.model_copy(update={"rabbitmq_url": "amqp://guest:guest@127.0.0.1:1/"}))
    async with app.router.lifespan_context(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://payment") as http:
            ready = await http.get("/health/ready")
            assert ready.json() == {"status": "ok", "broker": "disconnected"}
            assert (await http.get("/payments/openapi.json")).status_code == 200

async def test_relay_with_concurrent_replicas_publishes_each_event_once(store):
    await seed_outbox(store, 120)
    published: list[str] = []

    async def publish(event_type: str, envelope: dict) -> None:
        await asyncio.sleep(0.001)
        published.append(envelope["eventId"])

    async def replica() -> None:
        while await relay_once(store, publish, batch=10):
            pass

    await asyncio.gather(*(replica() for _ in range(3)))
    assert len(published) == 120
    assert len(set(published)) == 120
    assert await outbox(store) == []


async def test_relay_keeps_unpublished_events_when_broker_fails(store):
    await seed_outbox(store, 5)
    calls = 0

    async def flaky(event_type: str, envelope: dict) -> None:
        nonlocal calls
        calls += 1
        if calls == 3:
            raise ConnectionError("broker caiu")

    with pytest.raises(ConnectionError):
        await relay_once(store, flaky)
    assert len(await outbox(store)) == 3
    assert await relay_once(store, flaky) == 3


async def seed_outbox(store, count):
    now = datetime.now(UTC)
    for index in range(count):
        registration_id = f"outbox-{index}"
        await store.save(PaymentDocument(
            doc_id=document_id(registration_id),
            payment=PaymentRecord(id=uuid.uuid4(), registration_id=registration_id,
                                  user_id=uuid.uuid4(), amount_cents=100, currency="BRL",
                                  expires_at=now + timedelta(minutes=15), created_at=now, updated_at=now),
            outbox=[repo.envelope("payment.confirmed", {"n": index}, None)],
        ))


async def test_concurrent_duplicate_webhooks_commit_one_event(client, provider, store):
    payment = await create(client)
    responses = await asyncio.gather(*(send_webhook(client, provider, payment, event_id="same-concurrent") for _ in range(12)))
    assert sorted(response.json()["outcome"] for response in responses) == ["CONFIRMED"] + ["duplicate"] * 11
    assert len(await outbox(store)) == 1
    assert await status_of(store, payment["id"]) == "CONFIRMED"


async def test_outbox_ack_preserves_events_added_during_publish(store):
    await seed_outbox(store, 1)
    document = (await store.view("outbox"))[0]
    async def publish(kind, event):
        def append(current):
            current.outbox.append(repo.envelope("payment.refunded", {"n": 2}, None))
        await store.mutate(document.doc_id, append)
    assert await relay_once(store, publish) == 1
    assert [event["type"] for event in await outbox(store)] == ["payment.refunded"]


async def test_storage_errors_are_explicit_503(client, store):
    from app.db import StorageUnavailable
    async def unavailable():
        raise StorageUnavailable("unavailable")
    store.ready = unavailable
    response = await client.get("/health/ready")
    assert response.status_code == 503
    assert response.headers["content-type"] == "application/problem+json"


async def test_stale_worker_cannot_overwrite_webhook(client, provider, service, store):
    payment = await create(client)
    await make_due(store, payment["id"])
    original = service.provider.get_checkout
    async def racing(checkout_id):
        checkout = await original(checkout_id)
        await send_webhook(client, provider, payment)
        return checkout
    service.provider.get_checkout = racing
    await service.sync_once()
    row = (await store.by_id(uuid.UUID(payment["id"]))).payment
    assert row.status is Status.CONFIRMED and row.next_sync_at is None
    assert len(await outbox(store)) == 1


async def test_cancel_during_checkout_creation_schedules_provider_cancellation(client, provider, service, store):
    original = service.provider.create_checkout
    async def racing(**kwargs):
        checkout = await original(**kwargs)
        document = await store.by_id(uuid.UUID(kwargs["reference"]))
        await service.handle_registration_event(
            registration_event("registration.cancelled", document.payment.registration_id), "registration.cancelled")
        return checkout
    service.provider.create_checkout = racing
    payment = await create(client)
    assert await status_of(store, payment["id"]) == "CANCELLED"
    await service.sync_once()
    assert next(iter(provider.checkouts.values()))["status"] == "cancelled"
