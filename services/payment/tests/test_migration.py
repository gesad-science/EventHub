import uuid
from contextlib import asynccontextmanager
from datetime import UTC, datetime, timedelta

import pytest

from app import repo
from app.db import PaymentRecord, document_id
from app.migrate_postgres import migrate


class LegacyDatabase:
    def __init__(self):
        now = datetime.now(UTC)
        self.payment = PaymentRecord(
            id=uuid.uuid4(), registration_id=str(uuid.uuid4()), user_id=uuid.uuid4(),
            org_id=uuid.uuid4(), amount_cents=2550, currency="BRL",
            expires_at=now + timedelta(minutes=15), created_at=now, updated_at=now,
            provider_checkout_id="legacy-checkout", checkout_url="http://provider/legacy",
        )
        self.event = repo.envelope("payment.confirmed", {"paymentId": str(self.payment.id)}, None)
        self.closed = False

    async def set_type_codec(self, *args, **kwargs):
        pass

    @asynccontextmanager
    async def transaction(self, **kwargs):
        assert kwargs == {"isolation": "repeatable_read", "readonly": True}
        yield

    async def fetch(self, query):
        if "FROM payments" in query:
            return [self.payment.model_dump()]
        if "FROM outbox" in query:
            return [{"envelope": self.event}]
        assert "FROM processed_events" in query
        return [{"event_id": "legacy-webhook", "source": "provider", "type": "checkout.approved"}]

    async def close(self):
        self.closed = True


async def test_migration_preserves_ids_dates_pending_outbox_and_inbox_and_is_repeatable(store, monkeypatch):
    source = LegacyDatabase()
    async def connect(url):
        assert url == "legacy"
        return source
    monkeypatch.setattr("app.migrate_postgres.asyncpg.connect", connect)
    expected = {"payments": 1, "pendingEvents": 1, "processedEvents": 1}
    assert await migrate("legacy", store) == expected
    assert await migrate("legacy", store) == expected
    document = await store.load(document_id(source.payment.registration_id))
    assert document.payment == source.payment
    assert document.outbox == [source.event]
    assert await store.legacy_processed("legacy-webhook")
    assert source.closed


async def test_migration_refuses_to_overwrite_changed_destination(store, monkeypatch):
    source = LegacyDatabase()
    async def connect(url):
        return source
    monkeypatch.setattr("app.migrate_postgres.asyncpg.connect", connect)
    await migrate("legacy", store)
    def change(document):
        document.payment.amount_cents = 100
    await store.mutate(document_id(source.payment.registration_id), change)
    with pytest.raises(RuntimeError, match="Destino diverge"):
        await migrate("legacy", store)
    assert (await store.load(document_id(source.payment.registration_id))).payment.amount_cents == 100
