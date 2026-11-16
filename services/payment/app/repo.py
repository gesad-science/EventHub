"""Acesso ao banco. Toda função recebe a conexão para participar da transação de quem chama."""

import uuid
from datetime import UTC, datetime

import asyncpg

from .domain import Action, Status, Transition


def envelope(event_type: str, payload: dict, traceparent: str | None) -> dict:
    return {
        "eventId": str(uuid.uuid4()),
        "type": event_type,
        "version": 1,
        "occurredAt": datetime.now(UTC).isoformat(),
        "traceparent": traceparent,
        "payload": payload,
    }


async def enqueue_event(conn: asyncpg.Connection, event_type: str, payload: dict, traceparent: str | None) -> None:
    env = envelope(event_type, payload, traceparent)
    await conn.execute(
        "INSERT INTO outbox (id, type, envelope) VALUES ($1, $2, $3)",
        uuid.UUID(env["eventId"]),
        event_type,
        env,
    )


async def mark_processed(conn: asyncpg.Connection, event_id: str, source: str, event_type: str | None) -> bool:
    """False se o evento já tinha sido processado (entrega duplicada)."""
    inserted = await conn.fetchval(
        """INSERT INTO processed_events (event_id, source, type) VALUES ($1, $2, $3)
           ON CONFLICT (event_id) DO NOTHING RETURNING true""",
        event_id,
        source,
        event_type,
    )
    return bool(inserted)


async def insert_payment(conn: asyncpg.Connection, **fields) -> asyncpg.Record | None:
    """Insere a cobrança; None se já existe uma para a mesma inscrição."""
    return await conn.fetchrow(
        """INSERT INTO payments (id, registration_id, user_id, activity_id, event_id, org_id, amount_cents,
                                 currency, description, status, expires_at, traceparent, next_sync_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'PENDING', $10, $11, now() + make_interval(secs => $12))
           ON CONFLICT (registration_id) DO NOTHING
           RETURNING *""",
        fields["id"],
        fields["registration_id"],
        fields["user_id"],
        fields["activity_id"],
        fields["event_id"],
        fields["org_id"],
        fields["amount_cents"],
        fields["currency"],
        fields["description"],
        fields["expires_at"],
        fields["traceparent"],
        float(fields["first_check_in"]),
    )


async def get(conn: asyncpg.Connection, payment_id: uuid.UUID, *, for_update: bool = False) -> asyncpg.Record | None:
    lock = " FOR UPDATE" if for_update else ""
    return await conn.fetchrow(f"SELECT * FROM payments WHERE id = $1{lock}", payment_id)


async def get_by_registration(
    conn: asyncpg.Connection, registration_id: str, *, for_update: bool = False
) -> asyncpg.Record | None:
    lock = " FOR UPDATE" if for_update else ""
    return await conn.fetchrow(f"SELECT * FROM payments WHERE registration_id = $1{lock}", registration_id)


async def attach_checkout(conn: asyncpg.Connection, payment_id: uuid.UUID, checkout_id: str, url: str) -> asyncpg.Record:
    row = await conn.fetchrow(
        """UPDATE payments SET provider_checkout_id = $2, checkout_url = $3, updated_at = now()
           WHERE id = $1 AND provider_checkout_id IS NULL RETURNING *""",
        payment_id,
        checkout_id,
        url,
    )
    # Outra requisição concorrente com o mesmo registrationId já gravou o checkout (mesma idempotency key).
    return row or await get(conn, payment_id)


async def apply(conn: asyncpg.Connection, row: asyncpg.Record, t: Transition, **extra) -> asyncpg.Record:
    """Grava a transição e, se houver, o evento no outbox (mesma transação)."""
    action = t.action
    if action is Action.CANCEL and not row["provider_checkout_id"]:
        action = None  # nunca chegou a existir checkout no provedor
    updated = await conn.fetchrow(
        """UPDATE payments SET
               status = $2,
               provider_action = $3,
               next_sync_at = CASE WHEN $3::text IS NULL THEN NULL ELSE now() END,
               sync_attempts = 0,
               failure_reason = COALESCE($4, failure_reason),
               card_last4 = COALESCE($5, card_last4),
               confirmed_at = CASE WHEN $2 = 'CONFIRMED' THEN now() ELSE confirmed_at END,
               provider_refund_id = COALESCE($6, provider_refund_id),
               refunded_at = CASE WHEN $2 = 'REFUNDED' THEN now() ELSE refunded_at END,
               updated_at = now()
           WHERE id = $1 RETURNING *""",
        row["id"],
        t.status.value,
        action.value if action else None,
        extra.get("failure_reason"),
        extra.get("card_last4"),
        extra.get("refund_id"),
    )
    if t.event:
        await enqueue_event(conn, t.event, event_payload(updated, late=t.late), updated["traceparent"])
    return updated


def event_payload(row: asyncpg.Record, *, late: bool = False) -> dict:
    payload = {
        "paymentId": str(row["id"]),
        "registrationId": row["registration_id"],
        "userId": str(row["user_id"]),
        "activityId": row["activity_id"],
        "eventId": row["event_id"],
        "orgId": str(row["org_id"]) if row["org_id"] else None,
        "amountCents": row["amount_cents"],
        "currency": row["currency"],
        "status": row["status"],
    }
    status = Status(row["status"])
    if status is Status.CONFIRMED:
        payload["confirmedAt"] = row["confirmed_at"].isoformat()
        # true quando o pagamento chegou depois de a reserva expirar (o Registration decide o que fazer)
        payload["late"] = late
    elif status is Status.DECLINED:
        payload["reason"] = row["failure_reason"]
    elif status is Status.REFUNDED:
        payload["refundId"] = row["provider_refund_id"]
        payload["refundedAt"] = row["refunded_at"].isoformat()
    return payload


async def claim_for_sync(conn: asyncpg.Connection, *, lease_seconds: float, batch: int) -> list[asyncpg.Record]:
    """Pega cobranças vencidas para o worker. SKIP LOCKED + lease: réplicas não pegam a mesma linha."""
    return await conn.fetch(
        """UPDATE payments SET next_sync_at = now() + make_interval(secs => $1)
           WHERE id IN (SELECT id FROM payments WHERE next_sync_at <= now()
                        ORDER BY next_sync_at LIMIT $2 FOR UPDATE SKIP LOCKED)
           RETURNING *""",
        float(lease_seconds),
        batch,
    )


async def reschedule(conn: asyncpg.Connection, payment_id: uuid.UUID, at: datetime | None, *, failed: bool = False) -> None:
    await conn.execute(
        """UPDATE payments SET next_sync_at = $2,
                  sync_attempts = CASE WHEN $3 THEN sync_attempts + 1 ELSE 0 END
           WHERE id = $1""",
        payment_id,
        at,
        failed,
    )


async def clear_action(conn: asyncpg.Connection, payment_id: uuid.UUID, action: Action) -> None:
    await conn.execute(
        """UPDATE payments SET provider_action = NULL, next_sync_at = NULL, sync_attempts = 0, updated_at = now()
           WHERE id = $1 AND provider_action = $2""",
        payment_id,
        action.value,
    )


async def list_visible(
    conn: asyncpg.Connection,
    *,
    user_id: uuid.UUID,
    org_id: uuid.UUID | None,
    registration_id: str | None,
    status: str | None,
    limit: int,
    offset: int,
) -> list[asyncpg.Record]:
    return await conn.fetch(
        """SELECT * FROM payments
           WHERE (user_id = $1 OR ($2::uuid IS NOT NULL AND org_id = $2))
             AND ($3::text IS NULL OR registration_id = $3)
             AND ($4::text IS NULL OR status = $4)
           ORDER BY created_at DESC
           LIMIT $5 OFFSET $6""",
        user_id,
        org_id,
        registration_id,
        status,
        limit,
        offset,
    )
