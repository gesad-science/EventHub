#!/usr/bin/env bash
# Manutencao explicita: remove somente fatos financeiros sem cobranca na origem.
set -euo pipefail
namespace="${NAMESPACE:-eventhub}"
snapshot="$(mktemp)"
trap 'rm -f -- "$snapshot"' EXIT

kubectl -n "$namespace" exec -i deploy/payment -- python - > "$snapshot" <<'PY'
import asyncio
import json

from datetime import UTC, datetime
from app.config import Settings
from app.db import PaymentStore


async def main():
    settings = Settings()
    store = PaymentStore(settings.couchdb_url, settings.couchdb_database,
                         settings.couchdb_user, settings.couchdb_password)
    try:
        captured_at = datetime.now(UTC)
        documents = await store.view("by_id")
        print(json.dumps({
            "capturedAt": captured_at.isoformat(),
            "paymentIds": [str(document.payment.id) for document in documents],
        }))
    finally:
        await store.close()


asyncio.run(main())
PY

kubectl -n "$namespace" exec -i deploy/reports -- python -c '
import json
import sys
import uuid
from datetime import datetime

from sqlalchemy import create_engine, text

from app.config import settings

snapshot = json.load(sys.stdin)
payment_ids = [uuid.UUID(value) for value in snapshot["paymentIds"]]
captured_at = datetime.fromisoformat(snapshot["capturedAt"])
engine = create_engine(settings.database_url)
try:
    with engine.begin() as db:
        result = db.execute(text("""
            DELETE FROM payments
            WHERE source_occurred_at <= :captured
              AND NOT (id = ANY(CAST(:ids AS uuid[])))
        """), {"captured": captured_at, "ids": payment_ids})
        print(f"Reports: {result.rowcount} pagamentos sem cobranca na origem removidos da projecao.")
finally:
    engine.dispose()
' < "$snapshot"
