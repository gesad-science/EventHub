"""Casos de uso com CAS persistente; HTTP externo nunca ocorre dentro de um retry CAS."""
import json
import logging
import re
import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta

from . import repo
from .config import Settings
from .db import PaymentDocument, PaymentRecord, PaymentStore, document_id
from .domain import Action, RegistrationFact, Status, on_deadline_passed, on_provider_result, on_refund_completed, on_registration_fact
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
    pass


def new_traceparent() -> str:
    return f"00-{uuid.uuid4().hex}-{uuid.uuid4().hex[:16]}-01"


def log_ctx(row: PaymentRecord) -> str:
    trace_id = row.traceparent.split("-")[1] if row.traceparent else "-"
    return f"registration={row.registration_id} trace={trace_id}"


class PaymentService:
    def __init__(self, store: PaymentStore, provider: ProviderClient, settings: Settings,
                 on_change: Callable[[], None] = lambda: None):
        self.store, self.provider, self.settings = store, provider, settings
        self._on_change = on_change

    async def create(self, req: CreatePaymentRequest, traceparent: str | None) -> tuple[PaymentRecord, bool]:
        now = datetime.now(UTC)
        expires_at = req.expires_at or now + timedelta(seconds=self.settings.payment_ttl_seconds)
        if expires_at <= now:
            raise InvalidRequest("expiresAt já passou")
        traceparent = traceparent if traceparent and TRACEPARENT_RE.match(traceparent) else new_traceparent()
        doc_id = document_id(req.registration_id)
        document = PaymentDocument(doc_id=doc_id, payment=PaymentRecord(
            id=uuid.uuid4(), **req.model_dump(exclude={"expires_at"}), expires_at=expires_at,
            next_sync_at=now + timedelta(seconds=self.settings.reconcile_interval_seconds),
            traceparent=traceparent, created_at=now, updated_at=now,
        ))
        created = await self.store.save(document)
        if not created:
            existing = await self.store.load(doc_id)
            if existing is None:
                raise PaymentConflict("cobrança concorrente indisponível; tente novamente")
            document = existing
        row = document.payment
        if (row.user_id, row.amount_cents, row.currency, row.org_id, row.event_id, row.activity_id) != (
            req.user_id, req.amount_cents, req.currency, req.org_id, req.event_id, req.activity_id,
        ):
            raise PaymentConflict("já existe uma cobrança para esta inscrição com outros dados")
        if row.status is not Status.PENDING:
            raise PaymentConflict(f"a cobrança desta inscrição já foi finalizada ({row.status})")
        if row.checkout_url:
            return row, created
        checkout = await self.provider.create_checkout(
            idempotency_key=str(row.id), reference=str(row.id), amount_cents=row.amount_cents,
            currency=row.currency, description=row.description, return_url=self._return_url(row),
            expires_at=row.expires_at,
        )

        def attach(current: PaymentDocument) -> PaymentRecord:
            if current.payment.provider_checkout_id is None:
                current.payment.provider_checkout_id = checkout.id
                current.payment.checkout_url = checkout.url
                if current.payment.status in (Status.CANCELLED, Status.EXPIRED):
                    current.payment.provider_action = Action.CANCEL
                    current.payment.next_sync_at = datetime.now(UTC)
            return current.payment

        row = await self.store.mutate(doc_id, attach)
        self._on_change()
        log.info("cobrança %s criada, checkout %s (%s)", row.id, checkout.id, log_ctx(row))
        return row, created

    def _return_url(self, row: PaymentRecord) -> str:
        return self.settings.checkout_return_url.replace("{registrationId}", row.registration_id).replace("{paymentId}", str(row.id))

    async def get_visible(self, payment_id: uuid.UUID, caller: Caller) -> PaymentRecord | None:
        document = await self.store.by_id(payment_id)
        return document.payment if document and caller.can_see(document.payment) else None

    async def list_visible(self, caller: Caller, *, registration_id: str | None, status: Status | None,
                           limit: int, offset: int) -> list[PaymentRecord]:
        if registration_id:
            document = await self.store.load(document_id(registration_id))
            return [document.payment][offset:offset + limit] if document and caller.can_see(document.payment) and (
                status is None or document.payment.status is status) else []
        # Cada indice e restrito ao usuario/organizacao antes de ler documentos.
        found: dict[uuid.UUID, PaymentRecord] = {}
        scopes = [("by_user", str(caller.user_id))]
        if caller.is_org_member and caller.org_id:
            scopes.append(("by_org", str(caller.org_id)))
        for view, scope in scopes:
            skip = 0
            while True:
                documents = await self.store.view(
                    view, startkey=json.dumps([scope, {}]), endkey=json.dumps([scope]),
                    descending="true", limit=100, skip=skip,
                )
                for document in documents:
                    row = document.payment
                    if status is None or row.status is status:
                        found[row.id] = row
                if len(documents) < 100:
                    break
                skip += len(documents)
        return sorted(found.values(), key=lambda row: (row.created_at, str(row.id)), reverse=True)[offset:offset + limit]

    async def handle_webhook(self, event: ProviderEvent) -> str:
        try:
            payment_id = uuid.UUID(event.data.reference)
        except ValueError:
            log.warning("webhook %s com referência desconhecida", event.id)
            return "ignored"
        document = await self.store.by_id(payment_id)
        if document is None:
            log.warning("webhook %s para cobrança inexistente %s", event.id, payment_id)
            return "ignored"
        if await self.store.legacy_processed(event.id):
            return "duplicate"
        key = "provider:" + event.id

        def change(current: PaymentDocument) -> str:
            if key in current.inbox:
                return "duplicate"
            row, data = current.payment, event.data
            if (row.provider_checkout_id, row.amount_cents, row.currency) != (data.checkout_id, data.amount_cents, data.currency):
                log.warning("webhook %s não confere com a cobrança %s", event.id, row.id)
                return "ignored"
            current.inbox.append(key)
            if event.type not in ("checkout.approved", "checkout.declined"):
                return "ignored"
            return self._apply_result(current, approved=event.type == "checkout.approved",
                                      reason=data.reason, card_last4=data.card_last4)

        outcome = await self.store.mutate(document.doc_id, change)
        self._on_change()
        return outcome

    def _apply_result(self, document: PaymentDocument, *, approved: bool,
                      reason: str | None, card_last4: str | None) -> str:
        row = document.payment
        transition = on_provider_result(row.status, approved)
        if transition is None:
            return "noop"
        previous = row.status
        repo.apply(document, transition, failure_reason=None if approved else (reason or "declined"), card_last4=card_last4)
        log.info("cobrança %s: %s -> %s (%s)", row.id, previous, transition.status, log_ctx(row))
        return transition.status.value

    async def handle_registration_event(self, envelope: dict, routing_key: str) -> str:
        event_type = envelope.get("type") or routing_key
        try:
            fact = RegistrationFact(event_type)
        except ValueError:
            return "ignored"
        event_id, payload = envelope.get("eventId"), envelope.get("payload")
        registration_id = payload.get("registrationId") if isinstance(payload, dict) else None
        if not event_id or not registration_id:
            raise InvalidEvent(f"{event_type} sem eventId ou payload.registrationId")
        doc_id = document_id(str(registration_id))
        if await self.store.load(doc_id) is None:
            return "ignored"
        if await self.store.legacy_processed(str(event_id)):
            return "duplicate"
        key = "broker:" + str(event_id)

        def change(document: PaymentDocument) -> str:
            if key in document.inbox:
                return "duplicate"
            document.inbox.append(key)
            transition = on_registration_fact(document.payment.status, fact)
            if transition is None:
                return "noop"
            repo.apply(document, transition)
            return transition.status.value

        outcome = await self.store.mutate(doc_id, change)
        self._on_change()
        return outcome

    async def sync_once(self, *, batch: int = 20) -> int:
        now = datetime.now(UTC)
        candidates = await self.store.view("due", endkey=json.dumps(now.isoformat()), limit=batch)
        claimed = 0
        for candidate in candidates:
            token = uuid.uuid4().hex

            def claim(document: PaymentDocument) -> PaymentRecord | None:
                row = document.payment
                if row.next_sync_at is None or row.next_sync_at > now:
                    return None
                row.next_sync_at = now + timedelta(seconds=SYNC_LEASE_SECONDS)
                row.sync_token = token
                return row

            row = await self.store.mutate(candidate.doc_id, claim)
            if row is None:
                continue
            claimed += 1
            try:
                await self._sync(candidate.doc_id, row, token)
            except Exception as error:
                delay = min(MAX_BACKOFF_SECONDS, 5 * 2 ** min(row.sync_attempts, 10))
                log.log(logging.WARNING if isinstance(error, ProviderUnavailable) else logging.ERROR,
                        "sync da cobrança %s falhou; retry em %ss (%s)", row.id, delay, log_ctx(row), exc_info=True)

                def retry(document: PaymentDocument) -> None:
                    if document.payment.sync_token == token:
                        document.payment.next_sync_at = datetime.now(UTC) + timedelta(seconds=delay)
                        document.payment.sync_attempts += 1
                        document.payment.sync_token = None

                await self.store.mutate(candidate.doc_id, retry)
        if claimed:
            self._on_change()
        return claimed

    async def _sync(self, doc_id: str, row: PaymentRecord, token: str) -> None:
        checkout: Checkout | None = None
        refund_id: str | None = None
        if row.provider_action is Action.CANCEL:
            checkout = await self.provider.cancel_checkout(row.provider_checkout_id)
        elif row.provider_action is Action.REFUND:
            refund_id = await self.provider.refund(row.provider_checkout_id, idempotency_key=f"refund-{row.id}")
        elif row.status is Status.PENDING and row.provider_checkout_id:
            checkout = await self.provider.get_checkout(row.provider_checkout_id)

        def finish(document: PaymentDocument) -> None:
            current = document.payment
            if current.sync_token != token:
                return
            current.sync_token = None
            if current.provider_action != row.provider_action or current.status != row.status:
                return
            if row.provider_action is Action.REFUND:
                transition = on_refund_completed(current.status)
                if transition:
                    repo.apply(document, transition, refund_id=refund_id)
                return
            if checkout and (checkout.approved or checkout.declined):
                self._apply_result(document, approved=checkout.approved, reason=checkout.reason, card_last4=checkout.card_last4)
            if row.provider_action is Action.CANCEL:
                if current.provider_action is Action.CANCEL:
                    current.provider_action, current.next_sync_at = None, None
                return
            if current.status is not Status.PENDING:
                current.next_sync_at = None
                return
            now = datetime.now(UTC)
            deadline = current.expires_at + timedelta(seconds=self.settings.expiration_grace_seconds)
            if now >= deadline or (checkout and checkout.status in ("expired", "cancelled")):
                transition = on_deadline_passed(current.status)
                if transition:
                    repo.apply(document, transition)
            else:
                current.next_sync_at = min(now + timedelta(seconds=self.settings.reconcile_interval_seconds), deadline)

        await self.store.mutate(doc_id, finish)
