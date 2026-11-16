import json
import logging

import asyncpg

log = logging.getLogger(__name__)

MIGRATIONS: list[tuple[str, str]] = [
    (
        "001_init",
        """
        CREATE TABLE payments (
            id                   uuid PRIMARY KEY,
            -- Uma cobrança por inscrição: é o que torna o POST /payments idempotente.
            registration_id      text NOT NULL UNIQUE,
            user_id              uuid NOT NULL,
            activity_id          text,
            event_id             text,
            org_id               uuid,
            amount_cents         integer NOT NULL CHECK (amount_cents > 0),
            currency             char(3) NOT NULL,
            description          text,
            status               text NOT NULL CHECK (status IN
                                   ('PENDING', 'CONFIRMED', 'DECLINED', 'EXPIRED',
                                    'CANCELLED', 'REFUND_PENDING', 'REFUNDED')),
            failure_reason       text,
            provider_checkout_id text UNIQUE,
            checkout_url         text,
            card_last4           text,
            provider_refund_id   text,
            expires_at           timestamptz NOT NULL,
            confirmed_at         timestamptz,
            refunded_at          timestamptz,
            -- Trabalho pendente com o provedor (cancelar checkout / estornar) e próxima vez que o
            -- worker deve olhar a cobrança (ação, retry com backoff ou reconciliação).
            provider_action      text CHECK (provider_action IN ('cancel', 'refund')),
            next_sync_at         timestamptz,
            sync_attempts        integer NOT NULL DEFAULT 0,
            traceparent          text,
            created_at           timestamptz NOT NULL DEFAULT now(),
            updated_at           timestamptz NOT NULL DEFAULT now()
        );
        CREATE INDEX payments_next_sync_idx ON payments (next_sync_at) WHERE next_sync_at IS NOT NULL;
        CREATE INDEX payments_user_idx ON payments (user_id, created_at DESC);
        CREATE INDEX payments_org_idx ON payments (org_id, created_at DESC) WHERE org_id IS NOT NULL;

        -- Transactional Outbox: o evento é gravado na mesma transação da mudança de estado.
        CREATE TABLE outbox (
            id           uuid PRIMARY KEY,
            type         text NOT NULL,
            envelope     jsonb NOT NULL,
            occurred_at  timestamptz NOT NULL DEFAULT now(),
            published_at timestamptz
        );
        CREATE INDEX outbox_unpublished_idx ON outbox (occurred_at) WHERE published_at IS NULL;

        -- Deduplicação de eventos do broker (eventId) e de webhooks do provedor (id do evento).
        CREATE TABLE processed_events (
            event_id     text PRIMARY KEY,
            source       text NOT NULL,
            type         text,
            processed_at timestamptz NOT NULL DEFAULT now()
        );
        """,
    ),
]


async def _init_connection(conn: asyncpg.Connection) -> None:
    await conn.set_type_codec("jsonb", encoder=json.dumps, decoder=json.loads, schema="pg_catalog")


async def create_pool(dsn: str, *, max_size: int = 10) -> asyncpg.Pool:
    return await asyncpg.create_pool(dsn, min_size=1, max_size=max_size, init=_init_connection)


async def migrate(pool: asyncpg.Pool) -> None:
    """Aplica as migrações pendentes. O advisory lock serializa réplicas que sobem juntas."""
    async with pool.acquire() as conn:
        await conn.execute("SELECT pg_advisory_lock(hashtext('payment_migrations'))")
        try:
            await conn.execute(
                """CREATE TABLE IF NOT EXISTS schema_migrations (
                       id         text PRIMARY KEY,
                       applied_at timestamptz NOT NULL DEFAULT now())"""
            )
            applied = {r["id"] for r in await conn.fetch("SELECT id FROM schema_migrations")}
            for mid, sql in MIGRATIONS:
                if mid in applied:
                    continue
                async with conn.transaction():
                    await conn.execute(sql)
                    await conn.execute("INSERT INTO schema_migrations (id) VALUES ($1)", mid)
                log.info("migração aplicada: %s", mid)
        finally:
            await conn.execute("SELECT pg_advisory_unlock(hashtext('payment_migrations'))")
