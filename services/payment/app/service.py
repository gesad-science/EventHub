"""Casos de uso do Payment. Toda mudança de estado acontece em transação, com a linha travada
(FOR UPDATE) e com o evento gravado no outbox. Chamadas ao provedor ficam fora das transações."""

import logging
import re
import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta

import asyncpg

from . import repo
from .config import Settings
from .domain import (
    Action,
    RegistrationFact,
    Status,
    on_deadline_passed,
    on_provider_result,
    on_refund_completed,
    on_registration_fact,
)
from .identity import Caller
from .provider import Checkout, ProviderClient, ProviderUnavailable
from .schemas import CreatePaymentRequest, ProviderEvent

log = logging.getLogger(__name__)

TRACEPARENT_RE = re.compile(r"^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$")
SYNC_LEASE_SECONDS = 30
MAX_BACKOFF_SECONDS = 300


class PaymentConflict(Exception):
    pass


class InvalidRequest(Exception):
    pass


class InvalidEvent(Exception):
    """Mensagem que nunca vai ser processável (vai para a DLQ)."""


def new_traceparent() -> str:
    return f"00-{uuid.uuid4().hex}-{uuid.uuid4().hex[:16]}-01"


def log_ctx(row: asyncpg.Record) -> str:
    """Inscrição e trace id em todo log de transição: dá para seguir uma inscrição pelos logs de
    todos os serviços com um grep só (o trace id vem do traceparent mandado pelo Registration)."""
    trace_id = row["traceparent"].split("-")[1] if row["traceparent"] else "-"
    return f"registration={row['registration_id']} trace={trace_id}"


class PaymentService:
    def __init__(
        self,
        pool: asyncpg.Pool,
        provider: ProviderClient,
        settings: Settings,
        on_change: Callable[[], None] = lambda: None,
    ):
        self.pool = pool
        self.provider = provider
        self.settings = settings
        # Acorda o relay do outbox e o worker logo após um commit (sem isso eles esperam o próximo poll).
        self._on_change = on_change

    # ---------- criação (chamada síncrona do Registration) ----------

    async def create(self, req: CreatePaymentRequest, traceparent: str | None) -> tuple[asyncpg.Record, bool]:
        now = datetime.now(UTC)
        expires_at = req.expires_at or now + timedelta(seconds=self.settings.payment_ttl_seconds)
        if expires_at <= now:
            raise InvalidRequest("expiresAt já passou")
        if not traceparent or not TRACEPARENT_RE.match(traceparent):
            traceparent = new_traceparent()

        # Autocommit: a linha fica gravada antes de falar com o provedor (sem transação aberta durante o HTTP).
        async with self.pool.acquire() as conn:
            row = await repo.insert_payment(
                conn,
                id=uuid.uuid4(),
                registration_id=req.registration_id,
                user_id=req.user_id,
                activity_id=req.activity_id,
                event_id=req.event_id,
                org_id=req.org_id,
                amount_cents=req.amount_cents,
                currency=req.currency,
                description=req.description,
                expires_at=expires_at,
                traceparent=traceparent,
                first_check_in=self.settings.reconcile_interval_seconds,
            )
            created = row is not None
            if not created:
                row = await repo.get_by_registration(conn, req.registration_id)
                if (row["user_id"], row["amount_cents"], row["currency"]) != (
                    req.user_id,
                    req.amount_cents,
                    req.currency,
                ):
                    raise PaymentConflict("já existe uma cobrança para esta inscrição com outros dados")

        if row["status"] != Status.PENDING:
            raise PaymentConflict(f"a cobrança desta inscrição já foi finalizada ({row['status']})")
        if row["checkout_url"]:
            return row, created

        # Mesma idempotency key em retries/concorrência: o provedor devolve o mesmo checkout.
        checkout = await self.provider.create_checkout(
            idempotency_key=str(row["id"]),
            reference=str(row["id"]),
            amount_cents=row["amount_cents"],
            currency=row["currency"],
            description=row["description"],
            return_url=self._return_url(row),
            expires_at=row["expires_at"],
        )
        async with self.pool.acquire() as conn:
            row = await repo.attach_checkout(conn, row["id"], checkout.id, checkout.url)
        log.info("cobrança %s criada, checkout %s (%s)", row["id"], checkout.id, log_ctx(row))
        return row, created

    def _return_url(self, row: asyncpg.Record) -> str:
        return (
            self.settings.checkout_return_url.replace("{registrationId}", row["registration_id"])
            .replace("{paymentId}", str(row["id"]))
        )

    # ---------- leitura (usuário, via gateway) ----------

    async def get_visible(self, payment_id: uuid.UUID, caller: Caller) -> asyncpg.Record | None:
        async with self.pool.acquire() as conn:
            row = await repo.get(conn, payment_id)
        return row if row and caller.can_see(row) else None

    async def list_visible(
        self, caller: Caller, *, registration_id: str | None, status: Status | None, limit: int, offset: int
    ) -> list[asyncpg.Record]:
        async with self.pool.acquire() as conn:
            return await repo.list_visible(
                conn,
                user_id=caller.user_id,
                org_id=caller.org_id if caller.is_org_member else None,
                registration_id=registration_id,
                status=status.value if status else None,
                limit=limit,
                offset=offset,
            )

    # ---------- webhook do provedor ----------

    async def handle_webhook(self, event: ProviderEvent) -> str:
        data = event.data
        try:
            payment_id = uuid.UUID(data.reference)
        except ValueError:
            log.warning("webhook %s com referência desconhecida: %s", event.id, data.reference)
            return "ignored"
        async with self.pool.acquire() as conn, conn.transaction():
            if not await repo.mark_processed(conn, event.id, "provider", event.type):
                return "duplicate"
            row = await repo.get(conn, payment_id, for_update=True)
            if row is None:
                log.warning("webhook %s para cobrança inexistente %s", event.id, payment_id)
                return "ignored"
            if row["provider_checkout_id"] != data.checkout_id or row["amount_cents"] != data.amount_cents:
                log.warning("webhook %s não confere com a cobrança %s (checkout/valor)", event.id, payment_id)
                return "ignored"
            if event.type not in ("checkout.approved", "checkout.declined"):
                return "ignored"
            outcome = await self._apply_result(
                conn, row, approved=event.type == "checkout.approved", reason=data.reason, card_last4=data.card_last4
            )
        self._on_change()
        return outcome

    async def _apply_result(
        self, conn: asyncpg.Connection, row: asyncpg.Record, *, approved: bool, reason: str | None, card_last4: str | None
    ) -> str:
        t = on_provider_result(Status(row["status"]), approved)
        if t is None:
            return "noop"
        await repo.apply(conn, row, t, failure_reason=None if approved else (reason or "declined"), card_last4=card_last4)
        log.info("cobrança %s: %s -> %s%s (%s)", row["id"], row["status"], t.status,
                 " (pagamento atrasado)" if t.late else "", log_ctx(row))
        return t.status.value

    # ---------- eventos do Registration (fila q.payment) ----------

    async def handle_registration_event(self, envelope: dict, routing_key: str) -> str:
        event_type = envelope.get("type") or routing_key
        try:
            fact = RegistrationFact(event_type)
        except ValueError:
            return "ignored"
        event_id = envelope.get("eventId")
        payload = envelope.get("payload")
        registration_id = payload.get("registrationId") if isinstance(payload, dict) else None
        if not event_id or not registration_id:
            raise InvalidEvent(f"{event_type} sem eventId ou payload.registrationId")

        async with self.pool.acquire() as conn, conn.transaction():
            if not await repo.mark_processed(conn, str(event_id), "broker", event_type):
                return "duplicate"
            row = await repo.get_by_registration(conn, str(registration_id), for_update=True)
            if row is None:
                return "ignored"  # inscrição gratuita ou cobrança que nunca chegou a ser criada
            t = on_registration_fact(Status(row["status"]), fact)
            if t is None:
                return "noop"
            await repo.apply(conn, row, t)
        log.info("cobrança %s: %s -> %s por %s (%s)", row["id"], row["status"], t.status, event_type, log_ctx(row))
        self._on_change()
        return t.status.value

    # ---------- worker: ações no provedor, reconciliação e prazo ----------

    async def sync_once(self, *, batch: int = 20) -> int:
        async with self.pool.acquire() as conn:
            rows = await repo.claim_for_sync(conn, lease_seconds=SYNC_LEASE_SECONDS, batch=batch)
        for row in rows:
            try:
                await self._sync(row)
            except Exception as err:
                delay = min(MAX_BACKOFF_SECONDS, 5 * 2 ** row["sync_attempts"])
                level = logging.WARNING if isinstance(err, ProviderUnavailable) else logging.ERROR
                log.log(level, "sync da cobrança %s falhou (%s); nova tentativa em %ss (%s)", row["id"], err, delay,
                        log_ctx(row), exc_info=not isinstance(err, ProviderUnavailable))
                async with self.pool.acquire() as conn:
                    await repo.reschedule(conn, row["id"], datetime.now(UTC) + timedelta(seconds=delay), failed=True)
        if rows:
            self._on_change()
        return len(rows)

    async def _sync(self, row: asyncpg.Record) -> None:
        action = row["provider_action"]
        if action == Action.CANCEL:
            checkout = await self.provider.cancel_checkout(row["provider_checkout_id"])
            async with self.pool.acquire() as conn, conn.transaction():
                current = await repo.get(conn, row["id"], for_update=True)
                # 409 no cancelamento: o usuário pagou (ou teve o cartão recusado) antes de cancelarmos.
                if checkout and (checkout.approved or checkout.declined):
                    await self._apply_checkout(conn, current, checkout)
                await repo.clear_action(conn, row["id"], Action.CANCEL)
            return

        if action == Action.REFUND:
            refund_id = await self.provider.refund(row["provider_checkout_id"], idempotency_key=f"refund-{row['id']}")
            async with self.pool.acquire() as conn, conn.transaction():
                current = await repo.get(conn, row["id"], for_update=True)
                t = on_refund_completed(Status(current["status"]))
                if t:
                    await repo.apply(conn, current, t, refund_id=refund_id)
                    log.info("cobrança %s estornada, %s (%s)", row["id"], refund_id, log_ctx(row))
                else:
                    await repo.clear_action(conn, row["id"], Action.REFUND)
            return

        if row["status"] == Status.PENDING:
            await self._reconcile_pending(row)
            return

        async with self.pool.acquire() as conn:
            await repo.reschedule(conn, row["id"], None)

    async def _reconcile_pending(self, row: asyncpg.Record) -> None:
        """Confere no provedor uma cobrança pendente (webhook perdido) e aplica o prazo final."""
        now = datetime.now(UTC)
        deadline = row["expires_at"] + timedelta(seconds=self.settings.expiration_grace_seconds)
        checkout = await self.provider.get_checkout(row["provider_checkout_id"]) if row["provider_checkout_id"] else None
        async with self.pool.acquire() as conn, conn.transaction():
            current = await repo.get(conn, row["id"], for_update=True)
            if current["status"] != Status.PENDING:
                return
            if checkout and (checkout.approved or checkout.declined):
                await self._apply_checkout(conn, current, checkout)
            elif now >= deadline or (checkout and checkout.status in ("expired", "cancelled")):
                t = on_deadline_passed(Status.PENDING)
                await repo.apply(conn, current, t)
                log.info("cobrança %s expirada pelo prazo (%s)", row["id"], log_ctx(row))
            else:
                next_check = min(now + timedelta(seconds=self.settings.reconcile_interval_seconds), deadline)
                await repo.reschedule(conn, row["id"], next_check)

    async def _apply_checkout(self, conn: asyncpg.Connection, row: asyncpg.Record, checkout: Checkout) -> str:
        return await self._apply_result(
            conn, row, approved=checkout.approved, reason=checkout.reason, card_last4=checkout.card_last4
        )
