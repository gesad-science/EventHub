"""Outbox embutido na cobranca; leases CAS e entrega at-least-once com publisher confirms."""
import asyncio
import logging
import uuid
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta

from .db import PaymentDocument, PaymentStore

log = logging.getLogger(__name__)
Publish = Callable[[str, dict], Awaitable[None]]


async def relay_once(store: PaymentStore, publish: Publish, *, batch: int = 50) -> int:
    candidates = await store.view("outbox", limit=batch)
    count = 0
    for candidate in candidates:
        token = uuid.uuid4().hex

        def claim(document: PaymentDocument) -> list[dict]:
            now = datetime.now(UTC)
            if not document.outbox or (document.relay_until and document.relay_until > now):
                return []
            document.relay_until = now + timedelta(seconds=30)
            document.relay_token = token
            return document.outbox[:batch]

        events = await store.mutate(candidate.doc_id, claim)
        if not events:
            continue
        published: set[str] = set()
        try:
            for event in events:
                await publish(event["type"], event)
                published.add(event["eventId"])
                count += 1
        finally:
            def acknowledge(document: PaymentDocument) -> None:
                if document.relay_token == token:
                    document.outbox = [event for event in document.outbox if event["eventId"] not in published]
                    document.relay_token, document.relay_until = None, None

            await store.mutate(candidate.doc_id, acknowledge)
    return count


async def run_relay(store: PaymentStore, publish: Publish, is_ready: Callable[[], bool],
                    wake: asyncio.Event, poll_seconds: float, *, batch: int = 50) -> None:
    failures = 0
    while True:
        count, wait = 0, poll_seconds
        if is_ready():
            try:
                count = await relay_once(store, publish, batch=batch)
                failures = 0
            except Exception:
                failures += 1
                wait = min(poll_seconds * 2 ** min(failures, 10), 15)
                log.exception("outbox: falha ao publicar; nova tentativa em %.0fs", wait)
        if count >= batch:
            continue
        try:
            await asyncio.wait_for(wake.wait(), timeout=wait)
        except TimeoutError:
            pass
        wake.clear()
