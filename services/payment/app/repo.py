"""Transicoes puras do agregado: estado e evento sao salvos na mesma revisao CouchDB."""
import uuid
from datetime import UTC, datetime

from .db import PaymentDocument, PaymentRecord
from .domain import Action, Status, Transition


def envelope(event_type: str, payload: dict, traceparent: str | None) -> dict:
    return {
        "eventId": str(uuid.uuid4()), "type": event_type, "version": 1,
        "occurredAt": datetime.now(UTC).isoformat(), "traceparent": traceparent, "payload": payload,
    }


def apply(document: PaymentDocument, transition: Transition, **extra) -> None:
    row = document.payment
    action = transition.action
    if action is Action.CANCEL and not row.provider_checkout_id:
        action = None
    now = datetime.now(UTC)
    row.status = transition.status
    row.sync_token = None
    row.provider_action = action
    row.next_sync_at = now if action else None
    row.sync_attempts = 0
    row.updated_at = now
    if extra.get("failure_reason") is not None:
        row.failure_reason = extra["failure_reason"]
    if extra.get("card_last4") is not None:
        row.card_last4 = extra["card_last4"]
    if transition.status is Status.CONFIRMED:
        row.confirmed_at = now
    if extra.get("refund_id") is not None:
        row.provider_refund_id = extra["refund_id"]
    if transition.status is Status.REFUNDED:
        row.refunded_at = now
    if transition.event:
        document.outbox.append(envelope(transition.event, event_payload(row, late=transition.late), row.traceparent))


def event_payload(row: PaymentRecord, *, late: bool = False) -> dict:
    payload = {
        "paymentId": str(row.id), "registrationId": row.registration_id, "userId": str(row.user_id),
        "activityId": row.activity_id, "eventId": row.event_id,
        "orgId": str(row.org_id) if row.org_id else None,
        "amountCents": row.amount_cents, "currency": row.currency, "status": row.status.value,
    }
    if row.status is Status.CONFIRMED:
        payload.update(confirmedAt=row.confirmed_at.isoformat() if row.confirmed_at else None, late=late)
    elif row.status is Status.DECLINED:
        payload["reason"] = row.failure_reason
    elif row.status is Status.REFUNDED:
        payload.update(refundId=row.provider_refund_id,
                       refundedAt=row.refunded_at.isoformat() if row.refunded_at else None)
    return payload
