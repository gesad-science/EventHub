"""Relay do Transactional Outbox: lê eventos não publicados e manda para o exchange do RabbitMQ."""

import asyncio
import logging
from collections.abc import Awaitable, Callable

import asyncpg

log = logging.getLogger(__name__)

Publish = Callable[[str, dict], Awaitable[None]]


async def relay_once(pool: asyncpg.Pool, publish: Publish, *, batch: int = 50) -> int:
    """Publica um lote. FOR UPDATE SKIP LOCKED deixa várias réplicas rodarem o relay sem publicar o
    mesmo evento ao mesmo tempo. Entrega é at-least-once: quem consome deduplica pelo eventId."""
    published: list = []
    error: Exception | None = None
    async with pool.acquire() as conn, conn.transaction():
        rows = await conn.fetch(
            """SELECT id, type, envelope FROM outbox WHERE published_at IS NULL
               ORDER BY occurred_at LIMIT $1 FOR UPDATE SKIP LOCKED""",
            batch,
        )
        for row in rows:
            try:
                await publish(row["type"], row["envelope"])
            except Exception as err:  # broker caiu no meio do lote: marca o que já foi e tenta o resto depois
                error = err
                break
            published.append(row["id"])
        if published:
            await conn.execute("UPDATE outbox SET published_at = now() WHERE id = ANY($1::uuid[])", published)
    if error:
        raise error
    return len(published)


async def run_relay(
    pool: asyncpg.Pool,
    publish: Publish,
    is_ready: Callable[[], bool],
    wake: asyncio.Event,
    poll_seconds: float,
    *,
    batch: int = 50,
) -> None:
    failures = 0
    while True:
        count = 0
        wait = poll_seconds
        if is_ready():
            try:
                count = await relay_once(pool, publish, batch=batch)
                failures = 0
                if count:
                    log.debug("outbox: %d evento(s) publicado(s)", count)
            except Exception as err:
                failures += 1
                wait = min(poll_seconds * 2**failures, 15)
                log.warning("outbox: falha ao publicar (%s: %s); nova tentativa em %.0fs",
                            err.__class__.__name__, err, wait)
        if count == batch:
            continue
        try:
            await asyncio.wait_for(wake.wait(), timeout=wait)
        except TimeoutError:
            pass
        wake.clear()
