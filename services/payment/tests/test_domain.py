import pytest

from app.domain import (
    Action,
    RegistrationFact,
    Status,
    on_deadline_passed,
    on_provider_result,
    on_refund_completed,
    on_registration_fact,
)
from app.provider import InvalidSignature, sign, verify_signature


def test_provider_result_transitions():
    t = on_provider_result(Status.PENDING, approved=True)
    assert (t.status, t.event, t.late) == (Status.CONFIRMED, "payment.confirmed", False)
    t = on_provider_result(Status.PENDING, approved=False)
    assert (t.status, t.event) == (Status.DECLINED, "payment.declined")
    late = on_provider_result(Status.EXPIRED, approved=True)
    assert (late.status, late.event, late.late) == (Status.CONFIRMED, "payment.confirmed", True)
    after_cancel = on_provider_result(Status.CANCELLED, approved=True)
    assert (after_cancel.status, after_cancel.action, after_cancel.event) == (Status.REFUND_PENDING, Action.REFUND, None)
    for status in (Status.CONFIRMED, Status.DECLINED, Status.REFUNDED, Status.REFUND_PENDING):
        assert on_provider_result(status, approved=True) is None
    assert on_provider_result(Status.EXPIRED, approved=False) is None


def test_registration_fact_transitions():
    assert on_registration_fact(Status.PENDING, RegistrationFact.EXPIRED) == on_deadline_passed(Status.PENDING)
    assert on_registration_fact(Status.CONFIRMED, RegistrationFact.EXPIRED) is None
    t = on_registration_fact(Status.PENDING, RegistrationFact.CANCELLED)
    assert (t.status, t.action) == (Status.CANCELLED, Action.CANCEL)
    t = on_registration_fact(Status.CONFIRMED, RegistrationFact.CANCELLED)
    assert (t.status, t.action) == (Status.REFUND_PENDING, Action.REFUND)
    t = on_registration_fact(Status.PENDING, RegistrationFact.DECLINED)
    assert (t.status, t.action, t.event) == (Status.CANCELLED, Action.CANCEL, None)
    assert on_registration_fact(Status.CONFIRMED, RegistrationFact.DECLINED) is None
    t = on_registration_fact(Status.CONFIRMED, RegistrationFact.REFUND_REQUESTED)
    assert (t.status, t.action) == (Status.REFUND_PENDING, Action.REFUND)
    assert on_registration_fact(Status.PENDING, RegistrationFact.REFUND_REQUESTED) is None
    assert on_registration_fact(Status.REFUNDED, RegistrationFact.REFUND_REQUESTED) is None
    assert on_refund_completed(Status.REFUND_PENDING).event == "payment.refunded"
    assert on_refund_completed(Status.REFUNDED) is None


def test_signature_verification():
    body = b'{"id":"evt_1"}'
    header = sign("segredo", body, 1_000)
    verify_signature("segredo", header, body, tolerance=300, now=1_100)
    with pytest.raises(InvalidSignature, match="não confere"):
        verify_signature("outro", header, body, tolerance=300, now=1_100)
    with pytest.raises(InvalidSignature, match="não confere"):
        verify_signature("segredo", header, body + b" ", tolerance=300, now=1_100)
    with pytest.raises(InvalidSignature, match="tolerância"):
        verify_signature("segredo", header, body, tolerance=300, now=2_000)
    with pytest.raises(InvalidSignature, match="ausente"):
        verify_signature("segredo", None, body, tolerance=300)
    with pytest.raises(InvalidSignature, match="malformada"):
        verify_signature("segredo", "v1=abc", body, tolerance=300)
