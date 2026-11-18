"""Importacao offline e repetivel. Origem PostgreSQL preservada; destino nao pode ter escritas."""
import asyncio
import hashlib
import json
import os
from collections import defaultdict

import asyncpg

from .config import Settings
from .db import PaymentDocument, PaymentRecord, PaymentStore, document_id


async def migrate(source_url: str, store: PaymentStore) -> dict[str, int]:
    await store.initialize()
    connection = await asyncpg.connect(source_url)
    counts = {"payments": 0, "pendingEvents": 0, "processedEvents": 0}
    try:
        await connection.set_type_codec("jsonb", encoder=json.dumps, decoder=json.loads, schema="pg_catalog")
        async with connection.transaction(isolation="repeatable_read", readonly=True):
            rows = await connection.fetch("SELECT * FROM payments ORDER BY created_at, id")
            pending = defaultdict(list)
            for event in await connection.fetch("SELECT envelope FROM outbox WHERE published_at IS NULL ORDER BY occurred_at, id"):
                message = event["envelope"]
                pending[message["payload"]["paymentId"]].append(message)
            for row in rows:
                record = PaymentRecord.model_validate(dict(row))
                document = PaymentDocument(doc_id=document_id(record.registration_id),
                                           payment=record, outbox=pending[str(record.id)])
                current = await store.load(document.doc_id)
                if current is not None:
                    if current.payment != record or current.outbox != document.outbox:
                        raise RuntimeError(f"Destino diverge da origem na cobranca {record.id}; interrompa escritas e confira a migracao")
                elif not await store.save(document):
                    raise RuntimeError("Escrita concorrente durante a importacao offline")
                counts["payments"] += 1
                counts["pendingEvents"] += len(document.outbox)
            for processed in await connection.fetch("SELECT event_id, source, type FROM processed_events ORDER BY event_id"):
                doc_id = "processed:" + hashlib.sha256(processed["event_id"].encode()).hexdigest()
                body = {"_id": doc_id, "type": "legacy_processed", **dict(processed)}
                response = await store.request("PUT", f"{store.path}/{doc_id}", json=body, allowed=(409,))
                if response.status_code == 409:
                    existing = (await store.request("GET", f"{store.path}/{doc_id}")).json()
                    existing.pop("_rev")
                    if existing != body:
                        raise RuntimeError("Inbox legada diverge durante a importacao")
                counts["processedEvents"] += 1
            actual = await store.view("by_id")
            if len(actual) != len(rows):
                raise RuntimeError("Contagem do destino difere da origem; nao libere o Payment")
    finally:
        await connection.close()
    return counts


async def main() -> None:
    settings = Settings()
    store = PaymentStore(settings.couchdb_url, settings.couchdb_database,
                         settings.couchdb_user, settings.couchdb_password)
    try:
        print(json.dumps(await migrate(os.environ["LEGACY_DATABASE_URL"], store)))
    finally:
        await store.close()


if __name__ == "__main__":
    asyncio.run(main())
