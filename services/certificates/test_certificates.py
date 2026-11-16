#!/usr/bin/env python3
"""Testes do serviço de certificados.

- Unitários (sempre): código de autenticação, regras RN06, casos de uso, handlers de mensagens,
  imagem e API HTTP, usando Unit of Work e repositórios em memória (sem banco e sem broker).
- Integração com PostgreSQL (se houver DATABASE_URL ou CERTIFICATES_TEST_DATABASE_URL): os
  repositórios SQL reais num schema temporário, que é apagado no fim.

Uso:
  cd services/certificates && python3 test_certificates.py          # local
  make test-certificates                                             # dentro do pod
"""
from __future__ import annotations

import asyncio
import io
import json
import os
import sys
import threading
import unittest
import uuid
from datetime import datetime, timedelta, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)) if "__file__" in globals() else os.getcwd())
os.environ.setdefault("MESSAGING_ENABLED", "false")

from PIL import Image  # noqa: E402

from app.actor import Actor  # noqa: E402
from app.codes import ALPHABET, CrockfordCodeGenerator  # noqa: E402
from app.config import EligibilityMode, Settings  # noqa: E402
from app.container import Container  # noqa: E402
from app.eligibility import (  # noqa: E402
    AllOf, EligibilityContext, EligibilityPolicyFactory, EventPublished, HasAttendance,
    HasConfirmedRegistration, TargetNotCancelled,
)
from app.errors import CatalogNotSynced, DuplicateCertificate, Forbidden, NotEligible, NotFound  # noqa: E402
from app.messaging.envelope import OutboxWriter  # noqa: E402
from app.messaging.handlers import MessageDispatcher, default_handlers  # noqa: E402
from app.models import CatalogTarget, Certificate, RegistrationProjection, UserProfile  # noqa: E402
from app.rendering import CertificateContent, PillowCertificateRenderer  # noqa: E402
from app.repositories import (  # noqa: E402
    AttendanceRepository, CertificateRepository, InboxRepository, OutboxRepository,
    RegistrationRepository, TargetRepository, UnitOfWork, ProfileRepository,
)
from app.services import (  # noqa: E402
    CertificateQueryService, DeleteCertificateService, IssueCertificateCommand, IssueCertificateService, ValidateCertificateService,
)

NOW = datetime(2026, 11, 12, 15, 0, tzinfo=timezone.utc)
ORG = uuid.uuid4()
OTHER_ORG = uuid.uuid4()


# ======================================================================
# Fakes (implementam as mesmas interfaces que os repositórios SQL)
# ======================================================================
class FakeCertificates(CertificateRepository):
    def __init__(self):
        self.items: dict[uuid.UUID, Certificate] = {}
        self.lookups = 0

    def add(self, certificate):
        self.items[certificate.id] = certificate

    def remove(self, certificate_id, organization_id):
        certificate = self.items.get(certificate_id)
        if certificate is None or certificate.organization_id != organization_id:
            return None
        return self.items.pop(certificate_id)

    def get(self, certificate_id, with_image=False):
        return self.items.get(certificate_id)

    def find_by_code(self, code):
        self.lookups += 1
        return next((c for c in self.items.values() if c.code == code), None)

    def find_by_participant_and_target(self, participant_id, target_id):
        return next((c for c in self.items.values()
                     if c.participant_id == participant_id and c.target_id == target_id), None)

    def code_exists(self, code):
        return any(c.code == code for c in self.items.values())

    def list_by_participant(self, participant_id):
        return [c for c in self.items.values() if c.participant_id == participant_id]

    def list_by_organization(self, organization_id):
        return [c for c in self.items.values() if c.organization_id == organization_id]


class FakeTargets(TargetRepository):
    def __init__(self):
        self.items: dict[uuid.UUID, CatalogTarget] = {}

    def get(self, target_id):
        return self.items.get(target_id)

    def list_managed(self, organization_id):
        return [item for item in self.items.values() if item.organization_id == organization_id]

    def upsert(self, target):
        current = self.items.get(target.id)
        if current and (current.status in ("CANCELLED", "DELETED")
                        or current.source_updated_at > target.source_updated_at):
            return False
        self.items[target.id] = target
        return True


class FakeAttendances(AttendanceRepository):
    def __init__(self):
        self.items: set[tuple[uuid.UUID, uuid.UUID]] = set()

    def record(self, participant_id, target_id, checked_in_at):
        self.items.add((participant_id, target_id))

    def exists(self, participant_id, target_id):
        return (participant_id, target_id) in self.items


class FakeRegistrations(RegistrationRepository):
    def __init__(self):
        self.items: dict[uuid.UUID, RegistrationProjection] = {}

    def upsert(self, registration):
        current = self.items.get(registration.id)
        if current is None or current.source_occurred_at <= registration.source_occurred_at:
            self.items[registration.id] = registration

    def has_confirmed(self, participant_id, target_id):
        return any(r.participant_id == participant_id and r.target_id == target_id
                   and r.status == "confirmed" for r in self.items.values())


class FakeProfiles(ProfileRepository):
    def __init__(self, store):
        self.store = store
        self.items = {}

    def get(self, participant_id):
        return self.items.get(participant_id)

    def upsert(self, profile):
        current = self.items.get(profile.id)
        if current is None or current.source_updated_at <= profile.source_updated_at:
            self.items[profile.id] = profile

    def candidates(self, target_id):
        return [profile for profile in self.items.values()
                if self.store.registrations.has_confirmed(profile.id, target_id)
                and self.store.attendances.exists(profile.id, target_id)]


class FakeOutbox(OutboxRepository):
    def __init__(self):
        self.items = []

    def add(self, event):
        self.items.append(event)


class FakeInbox(InboxRepository):
    def __init__(self):
        self.seen: set[uuid.UUID] = set()

    def claim(self, event_id):
        if event_id in self.seen:
            return False
        self.seen.add(event_id)
        return True


class FakeUnitOfWork(UnitOfWork):
    """Estado compartilhado entre instâncias; mudanças só ficam visíveis após commit."""

    def __init__(self, store: FakeStore):
        self.store = store
        self.certificates = store.certificates
        self.targets = store.targets
        self.attendances = store.attendances
        self.registrations = store.registrations
        self.profiles = store.profiles
        self.outbox = store.outbox
        self.inbox = store.inbox

    def __enter__(self):
        self._pending_certs = dict(self.store.certificates.items)
        self._pending_outbox = list(self.store.outbox.items)
        return self

    def commit(self):
        self.store.commits += 1

    def rollback(self):
        self.store.certificates.items = self._pending_certs
        self.store.outbox.items = self._pending_outbox
        self.store.rollbacks += 1


class FakeStore:
    def __init__(self):
        self.certificates = FakeCertificates()
        self.targets = FakeTargets()
        self.attendances = FakeAttendances()
        self.registrations = FakeRegistrations()
        self.profiles = FakeProfiles(self)
        self.outbox = FakeOutbox()
        self.inbox = FakeInbox()
        self.commits = 0
        self.rollbacks = 0

    def uow(self) -> FakeUnitOfWork:
        return FakeUnitOfWork(self)


class FakeRenderer(PillowCertificateRenderer):
    def __init__(self):
        super().__init__()
        self.rendered: list[CertificateContent] = []

    def render(self, content):
        self.rendered.append(content)
        return b"\x89PNG-fake"


# ---------- builders ----------
def make_event(status="PUBLISHED", org=ORG, ends=NOW - timedelta(hours=1)) -> CatalogTarget:
    event_id = uuid.uuid4()
    return CatalogTarget(id=event_id, kind="event", event_id=event_id, organization_id=org,
                         title="Semana de Arquitetura", status=status, event_status=None,
                         starts_at=ends - timedelta(days=1), ends_at=ends, source_updated_at=NOW - timedelta(days=2))


def make_activity(event: CatalogTarget, status="SCHEDULED", ends=NOW - timedelta(hours=2)) -> CatalogTarget:
    return CatalogTarget(id=uuid.uuid4(), kind="activity", event_id=event.id,
                         organization_id=event.organization_id, title="Oficina de Microsserviços",
                         status=status, event_status=event.status, starts_at=ends - timedelta(hours=2),
                         ends_at=ends, source_updated_at=NOW - timedelta(days=2))


def organizer(org=ORG) -> Actor:
    return Actor(id=uuid.uuid4(), roles=frozenset({"organizer"}), org_id=org)


def participant() -> Actor:
    return Actor(id=uuid.uuid4(), roles=frozenset({"participant"}))


def envelope(event_type: str, payload: dict, event_id=None, occurred=NOW) -> dict:
    return {"eventId": str(event_id or uuid.uuid4()), "type": event_type, "version": 1,
            "occurredAt": occurred.isoformat(), "traceparent": None, "payload": payload}


class Scenario:
    """Monta serviço + fakes com um evento publicado e uma atividade encerrada."""

    def __init__(self, mode=EligibilityMode.ATTENDANCE):
        self.store = FakeStore()
        self.renderer = FakeRenderer()
        self.codes = CrockfordCodeGenerator("EH")
        self.event = make_event()
        self.activity = make_activity(self.event)
        self.store.targets.items.update({self.event.id: self.event, self.activity.id: self.activity})
        self.issue = IssueCertificateService(
            self.store.uow, EligibilityPolicyFactory.create(mode), self.codes, self.renderer,
            OutboxWriter(), "http://gw.test", clock=lambda: NOW)
        self.queries = CertificateQueryService(self.store.uow)
        self.validation = ValidateCertificateService(self.store.uow, self.codes)
        self.organizer = organizer()
        self.participant = participant()
        self.store.profiles.upsert(UserProfile(
            id=self.participant.id, name="Ana Souza", email="ana@example.com", source_updated_at=NOW))
        if mode == EligibilityMode.ATTENDANCE:
            self.confirm(self.participant, self.activity)

    def confirm(self, actor, target):
        self.store.registrations.upsert(RegistrationProjection(
            id=uuid.uuid4(), participant_id=actor.id, target_id=target.id,
            status="confirmed", source_occurred_at=NOW))

    def attend(self, actor=None, target=None):
        actor, target = actor or self.participant, target or self.activity
        self.store.attendances.items.add((actor.id, target.id))
        self.confirm(actor, target)

    def command(self, actor=None, target=None, name="Ana Souza"):
        return IssueCertificateCommand((actor or self.participant).id, (target or self.activity).id)


# ======================================================================
# Código de autenticação
# ======================================================================
class CodeGeneratorTests(unittest.TestCase):
    def setUp(self):
        self.codes = CrockfordCodeGenerator("EH")

    def test_format_and_uniqueness(self):
        generated = {self.codes.generate() for _ in range(2000)}
        self.assertEqual(len(generated), 2000)
        for code in list(generated)[:50]:
            self.assertRegex(code, r"^EH-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$")
            self.assertEqual(self.codes.normalize(code), code)

    def test_normalize_is_tolerant_to_typing(self):
        code = self.codes.generate()
        self.assertEqual(self.codes.normalize(code.lower()), code)
        self.assertEqual(self.codes.normalize(code.replace("-", " ")), code)
        self.assertEqual(self.codes.normalize(code[3:].replace("-", "")), code)  # sem prefixo
        self.assertEqual(self.codes.normalize(code.replace("0", "O").replace("1", "I")), code)

    def test_check_digit_rejects_any_single_substitution(self):
        code = self.codes.generate()
        compact = code.replace("-", "")[2:]
        for position in range(len(compact)):
            for symbol in ALPHABET:
                if symbol == compact[position]:
                    continue
                mutated = compact[:position] + symbol + compact[position + 1:]
                self.assertIsNone(self.codes.normalize(mutated), f"{mutated} deveria ser inválido")

    def test_rejects_garbage(self):
        for raw in ("", "EH", "EH-1234", "x" * 64, "EH-UUUU-UUUU-UUUU", "'; DROP TABLE certificates;--"):
            self.assertIsNone(self.codes.normalize(raw))


# ======================================================================
# RN06 — elegibilidade
# ======================================================================
class EligibilityTests(unittest.TestCase):
    def ctx(self, store, target, event, participant_id, now=NOW):
        return EligibilityContext(store.uow(), participant_id, target, event, now)

    def test_rules_individually(self):
        store, event = FakeStore(), make_event()
        activity, person = make_activity(event), uuid.uuid4()
        ok = self.ctx(store, activity, event, person)
        self.assertIsNone(TargetNotCancelled().reason(ok))
        self.assertIsNone(EventPublished().reason(ok))
        self.assertIsNotNone(HasAttendance().reason(ok))
        store.attendances.record(person, activity.id, NOW)
        self.assertIsNone(HasAttendance().reason(ok))

        self.assertIn("cancelada", TargetNotCancelled().reason(
            self.ctx(store, make_activity(event, status="CANCELLED"), event, person)))
        self.assertIn("publicado", EventPublished().reason(
            self.ctx(store, activity, make_event(status="DRAFT"), person)))

    def test_event_status_falls_back_to_activity_snapshot(self):
        store = FakeStore()
        activity = make_activity(make_event(status="CANCELLED"))
        self.assertIsNotNone(EventPublished().reason(self.ctx(store, activity, None, uuid.uuid4())))

    def test_event_level_certificate(self):
        store, event, person = FakeStore(), make_event(), uuid.uuid4()
        store.attendances.record(person, event.id, NOW)
        policy = EligibilityPolicyFactory.create(EligibilityMode.ATTENDANCE)
        self.assertEqual(policy.reasons(self.ctx(store, event, None, person)), [])

    def test_composite_accumulates_all_reasons(self):
        store = FakeStore()
        event = make_event(status="DRAFT")
        activity = make_activity(event, status="CANCELLED", ends=NOW + timedelta(hours=1))
        policy = EligibilityPolicyFactory.create(EligibilityMode.ATTENDANCE)
        self.assertIsInstance(policy, AllOf)
        self.assertEqual(len(policy.rules), 3)  # composição achatada
        self.assertEqual(len(policy.reasons(self.ctx(store, activity, event, uuid.uuid4()))), 3)

    def test_factory_selects_presence_strategy(self):
        self.assertIsInstance(EligibilityPolicyFactory.create(EligibilityMode.ATTENDANCE).rules[-1], HasAttendance)
        self.assertIsInstance(EligibilityPolicyFactory.create(EligibilityMode.REGISTRATION).rules[-1],
                              HasConfirmedRegistration)


# ======================================================================
# Casos de uso
# ======================================================================
class IssueCertificateTests(unittest.TestCase):
    def setUp(self):
        self.s = Scenario()

    def test_only_managers_can_issue(self):
        with self.assertRaises(Forbidden):
            self.s.issue.execute(self.s.participant, self.s.command())
        with self.assertRaises(Forbidden):  # papel sem organização
            self.s.issue.execute(Actor(uuid.uuid4(), frozenset({"organizer"}), None), self.s.command())

    def test_unknown_target_means_catalog_not_synced(self):
        with self.assertRaises(CatalogNotSynced):
            self.s.issue.execute(self.s.organizer, IssueCertificateCommand(uuid.uuid4(), uuid.uuid4()))

    def test_other_organization_cannot_see_target(self):
        self.s.attend()
        with self.assertRaises(NotFound):
            self.s.issue.execute(organizer(OTHER_ORG), self.s.command())

    def test_rejects_with_reasons_when_not_eligible(self):
        with self.assertRaises(NotEligible) as raised:
            self.s.issue.execute(self.s.organizer, self.s.command())
        self.assertEqual(raised.exception.errors, ["O participante não tem presença registrada."])
        self.assertEqual(self.s.store.certificates.items, {})
        self.assertEqual(self.s.store.outbox.items, [])

    def test_issues_before_event_and_activity_end(self):
        event = make_event(ends=NOW + timedelta(hours=1))
        activity = make_activity(event, ends=NOW + timedelta(minutes=5))
        self.s.store.targets.items[event.id] = event
        self.s.store.targets.items[activity.id] = activity
        for target in (event, activity):
            with self.subTest(kind=target.kind):
                self.s.attend(target=target)
                result = self.s.issue.execute(self.s.organizer, self.s.command(target=target))
                self.assertTrue(result.created)
                self.assertEqual(result.certificate.target_id, target.id)

    def test_issues_certificate_with_image_code_and_outbox_event(self):
        self.s.attend()
        result = self.s.issue.execute(self.s.organizer, self.s.command(name="Ana Souza"))
        cert = result.certificate
        self.assertTrue(result.created)
        self.assertEqual(self.s.codes.normalize(cert.code), cert.code)
        self.assertEqual((cert.participant_name, cert.title, cert.event_title),
                         ("Ana Souza", "Oficina de Microsserviços", "Semana de Arquitetura"))
        self.assertEqual((cert.organization_id, cert.issued_by, cert.issued_at),
                         (ORG, self.s.organizer.id, NOW))
        self.assertEqual(cert.image_png, b"\x89PNG-fake")
        self.assertEqual(len(cert.image_sha256), 64)
        rendered = self.s.renderer.rendered[0]
        self.assertEqual(rendered.code, cert.code)
        self.assertEqual(rendered.validation_url, f"http://gw.test/api/v1/public/certificates/validate/{cert.code}")

        [message] = self.s.store.outbox.items
        self.assertEqual(message.event_type, "certificate.issued")
        self.assertEqual(message.aggregate_id, cert.id)
        self.assertEqual(set(message.envelope), {"eventId", "type", "version", "occurredAt", "traceparent", "payload"})
        self.assertEqual(message.envelope["type"], "certificate.issued")
        self.assertEqual(message.envelope["payload"]["code"], cert.code)
        self.assertEqual(message.envelope["payload"]["participantId"], str(self.s.participant.id))

    def test_issue_is_idempotent_per_participant_and_target(self):
        self.s.attend()
        first = self.s.issue.execute(self.s.organizer, self.s.command())
        again = self.s.issue.execute(self.s.organizer, self.s.command(name="Outro Nome"))
        self.assertFalse(again.created)
        self.assertEqual(again.certificate.code, first.certificate.code)
        self.assertEqual(len(self.s.store.certificates.items), 1)
        self.assertEqual(len(self.s.store.outbox.items), 1)

    def test_concurrent_duplicate_returns_existing(self):
        """Simula a corrida: o commit perde para outra emissão (DuplicateCertificate)."""
        self.s.attend()
        winner = Certificate(id=uuid.uuid4(), code=self.s.codes.generate(), participant_id=self.s.participant.id,
                             target_id=self.s.activity.id, organization_id=ORG)
        store, original_commit = self.s.store, FakeUnitOfWork.commit
        calls = {"n": 0}

        def racing_commit(uow):
            calls["n"] += 1
            if calls["n"] == 1:
                store.certificates.items = {winner.id: winner}  # a outra transação venceu
                raise DuplicateCertificate()
            original_commit(uow)

        FakeUnitOfWork.commit = racing_commit
        try:
            result = self.s.issue.execute(self.s.organizer, self.s.command())
        finally:
            FakeUnitOfWork.commit = original_commit
        self.assertFalse(result.created)
        self.assertIs(result.certificate, winner)

    def test_registration_mode(self):
        s = Scenario(EligibilityMode.REGISTRATION)
        with self.assertRaises(NotEligible):
            s.issue.execute(s.organizer, s.command())
        s.store.registrations.upsert(RegistrationProjection(
            id=uuid.uuid4(), participant_id=s.participant.id, target_id=s.activity.id,
            status="confirmed", source_occurred_at=NOW))
        self.assertTrue(s.issue.execute(s.organizer, s.command()).created)

    def test_missing_profile_is_explicitly_unsynchronized(self):
        self.s.attend()
        self.s.store.profiles.items.clear()
        with self.assertRaises(CatalogNotSynced):
            self.s.issue.execute(self.s.organizer, self.s.command())
        self.assertEqual(self.s.store.certificates.items, {})


class QueryAndValidationTests(unittest.TestCase):
    def setUp(self):
        self.s = Scenario()
        self.s.attend()
        self.cert = self.s.issue.execute(self.s.organizer, self.s.command()).certificate

    def test_owner_and_same_org_can_read(self):
        self.assertIs(self.s.queries.get(self.s.participant, self.cert.id), self.cert)
        self.assertIs(self.s.queries.get(organizer(ORG), self.cert.id), self.cert)
        self.assertEqual(self.s.queries.list_mine(self.s.participant), [self.cert])
        self.assertEqual(self.s.queries.list_managed(organizer(ORG)), [self.cert])

    def test_others_cannot_read(self):
        for actor in (participant(), organizer(OTHER_ORG)):
            with self.assertRaises(NotFound):
                self.s.queries.get(actor, self.cert.id)
        self.assertEqual(self.s.queries.list_mine(participant()), [])
        self.assertEqual(self.s.queries.list_managed(organizer(OTHER_ORG)), [])
        with self.assertRaises(Forbidden):
            self.s.queries.list_managed(self.s.participant)

    def test_validate(self):
        self.assertTrue(self.s.validation.validate(self.cert.code).valid)
        self.assertTrue(self.s.validation.validate(self.cert.code.lower().replace("-", "")).valid)
        unknown = self.s.codes.generate()
        self.assertFalse(self.s.validation.validate(unknown).valid)

    def test_invalid_format_does_not_hit_database(self):
        before = self.s.store.certificates.lookups
        result = self.s.validation.validate("EH-0000-0000-0001")  # dígito verificador errado
        self.assertFalse(result.valid)
        self.assertEqual(self.s.store.certificates.lookups, before)


# ======================================================================
# Mensagens (integração com Catalog, Checkin e Registration)
# ======================================================================
def catalog_activity_payload(activity_id, event_id, org, status="SCHEDULED", event_status="PUBLISHED",
                             updated=NOW, ends=NOW - timedelta(hours=1)):
    return {"activity": {"id": str(activity_id), "event_id": str(event_id), "title": "Palestra",
                         "status": status, "starts_at": (ends - timedelta(hours=1)).isoformat(),
                         "ends_at": ends.isoformat(), "updated_at": updated.isoformat(),
                         "capacity": 10, "price": "0.00"},
            "organizationId": str(org), "eventStatus": event_status}


class MessageHandlerTests(unittest.TestCase):
    def setUp(self):
        self.store = FakeStore()
        self.dispatcher = MessageDispatcher(self.store.uow, default_handlers())

    def test_routing_keys(self):
        self.assertEqual(set(self.dispatcher.routing_keys), {
            "catalog.event.*", "catalog.activity.*", "attendance.checked_in",
            "registration.confirmed", "registration.cancelled", "registration.updated", "identity.user.updated"})

    def test_identity_profiles_and_registration_snapshots(self):
        person, target, reg = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
        self.dispatcher.dispatch(envelope("identity.user.updated", {
            "id": str(person), "name": "Nome atualizado", "email": "ana@example.com", "updatedAt": NOW.isoformat()}))
        self.dispatcher.dispatch(envelope("identity.user.updated", {
            "id": str(person), "name": "Nome antigo", "email": "old@example.com",
            "updatedAt": (NOW - timedelta(seconds=1)).isoformat()}))
        self.assertEqual(self.store.profiles.get(person).name, "Nome atualizado")
        self.dispatcher.dispatch(envelope("registration.updated", {
            "id": str(reg), "participantId": str(person), "eventId": str(target), "status": "confirmed"}))
        self.assertTrue(self.store.registrations.has_confirmed(person, target))

    def test_catalog_event_and_activity_snapshots(self):
        event_id, activity_id = uuid.uuid4(), uuid.uuid4()
        self.dispatcher.dispatch(envelope("catalog.event.published", {"event": {
            "id": str(event_id), "organization_id": str(ORG), "title": "Congresso", "status": "PUBLISHED",
            "starts_at": "2026-11-01T09:00:00+00:00", "ends_at": "2026-11-02T18:00:00+00:00",
            "updated_at": NOW.isoformat()}}))
        self.dispatcher.dispatch(envelope("catalog.activity.published",
                                          catalog_activity_payload(activity_id, event_id, ORG)))
        event, activity = self.store.targets.get(event_id), self.store.targets.get(activity_id)
        self.assertEqual((event.kind, event.title, event.organization_id), ("event", "Congresso", ORG))
        self.assertEqual((activity.kind, activity.event_id, activity.event_status), ("activity", event_id, "PUBLISHED"))

    def test_deleted_activity_is_terminal(self):
        activity_id, event_id = uuid.uuid4(), uuid.uuid4()
        self.dispatcher.dispatch(envelope("catalog.activity.deleted",
                                          catalog_activity_payload(activity_id, event_id, ORG)))
        self.assertEqual(self.store.targets.get(activity_id).status, "DELETED")

    def test_duplicate_event_id_is_ignored(self):
        message = envelope("attendance.checked_in", {"participantId": str(uuid.uuid4()),
                                                     "targetId": str(uuid.uuid4())})
        self.assertTrue(self.dispatcher.dispatch(message))
        self.assertFalse(self.dispatcher.dispatch(message))

    def test_attendance_contract_aliases(self):
        person, activity, event = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
        self.dispatcher.dispatch(envelope("attendance.checked_in",
                                          {"userId": str(person), "activityId": str(activity)}))
        self.dispatcher.dispatch(envelope("attendance.checked_in",
                                          {"participantId": str(person), "eventId": str(event)}))
        self.assertTrue(self.store.attendances.exists(person, activity))
        self.assertTrue(self.store.attendances.exists(person, event))

    def test_attendance_without_target_fails_for_retry_or_dlq(self):
        with self.assertRaises(ValueError):
            self.dispatcher.dispatch(envelope("attendance.checked_in", {"participantId": str(uuid.uuid4())}))

    def test_registration_projection_uses_registration_contract(self):
        person, event, activity, reg = uuid.uuid4(), uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
        dto = {"id": str(reg), "participantId": str(person), "eventId": str(event),
               "activityId": str(activity), "kind": "activity", "status": "confirmed", "price": 0,
               "createdAt": NOW.isoformat(), "expiresAt": None, "checkedIn": False}
        self.dispatcher.dispatch(envelope("registration.confirmed", dto, occurred=NOW))
        self.assertTrue(self.store.registrations.has_confirmed(person, activity))
        self.dispatcher.dispatch(envelope("registration.cancelled", {**dto, "status": "cancelled"},
                                          occurred=NOW + timedelta(seconds=1)))
        self.assertFalse(self.store.registrations.has_confirmed(person, activity))

    def test_unknown_type_is_acknowledged(self):
        self.assertFalse(self.dispatcher.dispatch(envelope("payment.confirmed", {})))

    def test_malformed_envelope_raises(self):
        with self.assertRaises(Exception):
            self.dispatcher.dispatch({"type": "catalog.activity.updated"})


# ======================================================================
# Imagem
# ======================================================================
class RendererTests(unittest.TestCase):
    def test_renders_png_with_long_texts(self):
        png = PillowCertificateRenderer().render(CertificateContent(
            participant_name="Maria Aparecida dos Santos Oliveira de Albuquerque Cavalcanti " * 2,
            title="Oficina " + "muito longa " * 30, kind="activity", event_title="Congresso",
            ended_at=NOW, issued_at=NOW, code="EH-ABCD-EFGH-JKM0", validation_url="http://x/validate"))
        image = Image.open(io.BytesIO(png))
        self.assertEqual((image.format, image.size), ("PNG", (1600, 1131)))


# ======================================================================
# API HTTP (cliente ASGI mínimo, sem dependências extras)
# ======================================================================
def asgi_request(app, method, path, headers=None, body=None):
    raw = json.dumps(body).encode() if body is not None else b""
    scope = {"type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": method,
             "scheme": "http", "path": path, "raw_path": path.encode(), "query_string": b"",
             "root_path": "", "server": ("test", 80), "client": ("127.0.0.1", 1),
             "headers": [(k.lower().encode(), v.encode()) for k, v in
                         {"content-type": "application/json", **(headers or {})}.items()]}
    messages = [{"type": "http.request", "body": raw, "more_body": False}]
    sent = []

    async def receive():
        return messages.pop(0) if messages else {"type": "http.disconnect"}

    async def send(message):
        sent.append(message)

    asyncio.run(app(scope, receive, send))
    start = next(m for m in sent if m["type"] == "http.response.start")
    content = b"".join(m.get("body", b"") for m in sent if m["type"] == "http.response.body")
    response_headers = {k.decode(): v.decode() for k, v in start["headers"]}
    return start["status"], response_headers, content


def identity(actor: Actor) -> dict:
    headers = {"x-user-id": str(actor.id), "x-user-roles": ",".join(sorted(actor.roles))}
    if actor.org_id:
        headers["x-org-id"] = str(actor.org_id)
    return headers


class ApiTests(unittest.TestCase):
    def setUp(self):
        from app.main import create_app
        self.s = Scenario()
        self.s.issue._renderer = PillowCertificateRenderer()  # PNG real
        self.app = create_app()
        self.app.state.container = Container(
            settings=Settings(messaging_enabled=False), engine=None, issue=self.s.issue,
            queries=self.s.queries, validation=self.s.validation, dispatcher=None,
            delete=DeleteCertificateService(self.s.store.uow, OutboxWriter()))

    def call(self, method, path, actor=None, body=None):
        status, headers, content = asgi_request(self.app, method, path, identity(actor) if actor else {}, body)
        is_json = "json" in headers.get("content-type", "")
        return status, headers, json.loads(content) if is_json else content

    def issue_body(self):
        return {"participantId": str(self.s.participant.id), "participantName": "Nome forjado pelo cliente",
                "targetId": str(self.s.activity.id)}

    def test_delete_is_authorized_invalidates_and_allows_reissue(self):
        self.s.attend()
        _, _, original = self.call("POST", "/api/v1/certificates", self.s.organizer, self.issue_body())
        path = f"/api/v1/certificates/{original['id']}"
        self.assertEqual(self.call("DELETE", path)[0], 401)
        self.assertEqual(self.call("DELETE", path, self.s.participant)[0], 403)
        self.assertEqual(self.call("DELETE", path, organizer(OTHER_ORG))[0], 404)
        self.assertEqual(self.call("GET", path, self.s.organizer)[0], 200)
        self.assertEqual(self.call("DELETE", path, self.s.organizer)[0], 204)
        self.assertEqual(self.call("GET", path, self.s.participant)[0], 404)
        self.assertEqual(self.call("GET", path + "/image", self.s.participant)[0], 404)
        self.assertFalse(self.s.validation.validate(original["code"]).valid)
        self.assertEqual(self.s.queries.list_mine(self.s.participant), [])
        self.assertEqual(self.s.queries.list_managed(self.s.organizer), [])
        self.assertEqual(self.call("DELETE", path, self.s.organizer)[0], 404)
        self.assertEqual(self.s.store.outbox.items[-1].event_type, "certificate.deleted")
        status, _, replacement = self.call("POST", "/api/v1/certificates", self.s.organizer, self.issue_body())
        self.assertEqual(status, 201)
        self.assertNotEqual(replacement["id"], original["id"])
        self.assertNotEqual(replacement["code"], original["code"])
        self.assertFalse(self.s.validation.validate(original["code"]).valid)
        self.assertTrue(self.s.validation.validate(replacement["code"]).valid)

    def test_requires_identity(self):
        status, headers, body = self.call("GET", "/api/v1/certificates/me")
        self.assertEqual(status, 401)
        self.assertEqual(headers["content-type"], "application/problem+json")
        self.assertEqual(body["status"], 401)

    def test_validation_error_is_problem_json(self):
        status, headers, body = self.call("POST", "/api/v1/certificates", self.s.organizer, {"participantName": "A"})
        self.assertEqual((status, headers["content-type"]), (422, "application/problem+json"))
        self.assertTrue(body["errors"])

    def test_not_eligible_returns_409_with_reasons(self):
        status, _, body = self.call("POST", "/api/v1/certificates", self.s.organizer, self.issue_body())
        self.assertEqual(status, 409)
        self.assertEqual(body["errors"], ["O participante não tem presença registrada."])

    def test_full_flow(self):
        self.s.attend()
        status, headers, created = self.call("POST", "/api/v1/certificates", self.s.organizer, self.issue_body())
        self.assertEqual(status, 201, created)
        self.assertEqual(created["participantName"], "Ana Souza")  # vem do Identity, não do cliente
        self.assertEqual(created["activityId"], str(self.s.activity.id))
        self.assertEqual(headers["location"], f"/api/v1/certificates/{created['id']}")
        status, _, again = self.call("POST", "/api/v1/certificates", self.s.organizer, self.issue_body())
        self.assertEqual((status, again["code"]), (200, created["code"]))

        status, _, mine = self.call("GET", "/api/v1/certificates/me", self.s.participant)
        self.assertEqual((status, [c["id"] for c in mine]), (200, [created["id"]]))
        status, _, _ = self.call("GET", f"/api/v1/certificates/{created['id']}", participant())
        self.assertEqual(status, 404)
        status, _, managed = self.call("GET", "/api/v1/certificates/managed", self.s.organizer)
        self.assertEqual(len(managed), 1)
        status, _, _ = self.call("GET", "/api/v1/certificates/managed", self.s.participant)
        self.assertEqual(status, 403)

        status, headers, png = self.call("GET", created["imageUrl"], self.s.participant)
        self.assertEqual((status, headers["content-type"]), (200, "image/png"))
        self.assertTrue(png.startswith(b"\x89PNG\r\n\x1a\n"))
        self.assertEqual(headers["etag"], f'"{created["imageSha256"]}"')

        status, _, ok = self.call("GET", created["validationUrl"])
        self.assertEqual((status, ok["valid"], ok["certificate"]["participantName"]), (200, True, "Ana Souza"))
        self.assertNotIn("participantId", ok["certificate"])
        status, _, bad = self.call("GET", "/api/v1/public/certificates/validate/EH-0000-0000-0000")
        self.assertEqual((status, bad["valid"], bad["certificate"]), (200, False, None))

    def test_dropdown_options_require_registration_and_presence_and_isolate_organization(self):
        other_event = make_event(org=OTHER_ORG)
        self.s.store.targets.items[other_event.id] = other_event
        path = f"/api/v1/certificates/targets/{self.s.activity.id}/participants"
        status, _, targets = self.call("GET", "/api/v1/certificates/targets", self.s.organizer)
        self.assertEqual(status, 200)
        self.assertEqual({item["id"] for item in targets}, {str(self.s.event.id), str(self.s.activity.id)})
        self.assertEqual(self.call("GET", path, self.s.organizer)[2], [])
        self.s.attend()
        status, _, people = self.call("GET", path, self.s.organizer)
        self.assertEqual((status, people), (200, [{
            "id": str(self.s.participant.id), "name": "Ana Souza", "email": "ana@example.com"}]))
        self.assertEqual(self.call("GET", path, organizer(OTHER_ORG))[0], 404)
        self.assertEqual(self.call("GET", path, self.s.participant)[0], 403)
        self.assertEqual(self.call("GET", "/api/v1/certificates/targets", self.s.participant)[0], 403)
        for reg in self.s.store.registrations.items.values():
            reg.status = "cancelled"
        self.assertEqual(self.call("GET", path, self.s.organizer)[2], [])
        status, _, body = self.call("POST", "/api/v1/certificates", self.s.organizer, self.issue_body())
        self.assertEqual(status, 409)
        self.assertIn("O participante não tem inscrição confirmada.", body["errors"])

    def test_openapi_marks_protected_routes(self):
        status, _, schema = self.call("GET", "/certificates/openapi.json")
        self.assertEqual(status, 200)
        self.assertEqual(schema["paths"]["/api/v1/certificates"]["post"]["security"], [{"BearerAuth": []}])
        self.assertNotIn("security", schema["paths"]["/api/v1/public/certificates/validate/{code}"]["get"])


# ======================================================================
# Integração com PostgreSQL (schema temporário)
# ======================================================================
TEST_DB = os.environ.get("CERTIFICATES_TEST_DATABASE_URL") or os.environ.get("DATABASE_URL")


@unittest.skipUnless(TEST_DB, "defina DATABASE_URL para os testes com PostgreSQL")
class SqlRepositoryTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        from alembic.config import Config
        from alembic.migration import MigrationContext
        from alembic.operations import Operations
        from alembic.script import ScriptDirectory
        from sqlalchemy import create_engine, text
        from sqlalchemy.orm import sessionmaker
        from app.repositories import SqlUnitOfWork
        cls.schema = f"test_certificates_{uuid.uuid4().hex[:8]}"
        admin = create_engine(TEST_DB)
        with admin.begin() as connection:
            connection.execute(text(f'CREATE SCHEMA "{cls.schema}"'))
        admin.dispose()
        cls.engine = create_engine(TEST_DB, connect_args={"options": f"-csearch_path={cls.schema}"})
        scripts = ScriptDirectory.from_config(Config("alembic.ini"))
        with cls.engine.begin() as connection:
            with Operations.context(MigrationContext.configure(connection)):
                for revision in reversed(list(scripts.walk_revisions())):
                    revision.module.upgrade()
        factory = sessionmaker(bind=cls.engine, expire_on_commit=False)
        cls.uow = staticmethod(lambda: SqlUnitOfWork(factory))

    @classmethod
    def tearDownClass(cls):
        from sqlalchemy import text
        cls.engine.dispose()
        from sqlalchemy import create_engine
        admin = create_engine(TEST_DB)
        with admin.begin() as connection:
            connection.execute(text(f'DROP SCHEMA "{cls.schema}" CASCADE'))
        admin.dispose()

    def test_target_upsert_respects_version_and_terminal_states(self):
        event = make_event()
        activity = make_activity(event)
        with self.uow() as uow:
            self.assertTrue(uow.targets.upsert(activity))
        older = make_activity(event)
        older.id, older.title, older.source_updated_at = activity.id, "Antigo", activity.source_updated_at - timedelta(hours=1)
        with self.uow() as uow:
            self.assertFalse(uow.targets.upsert(older))
            self.assertEqual(uow.targets.get(activity.id).title, "Oficina de Microsserviços")
        cancelled = make_activity(event, status="CANCELLED")
        cancelled.id, cancelled.source_updated_at = activity.id, NOW
        with self.uow() as uow:
            self.assertTrue(uow.targets.upsert(cancelled))
        revived = make_activity(event)
        revived.id, revived.source_updated_at = activity.id, NOW + timedelta(days=1)
        with self.uow() as uow:
            self.assertFalse(uow.targets.upsert(revived))
            self.assertEqual(uow.targets.get(activity.id).status, "CANCELLED")

    def test_event_status_propagates_to_known_activities(self):
        event = make_event(status="PUBLISHED")
        activity = make_activity(event)
        with self.uow() as uow:
            uow.targets.upsert(event)
            uow.targets.upsert(activity)
        event.status, event.source_updated_at = "CANCELLED", NOW
        with self.uow() as uow:
            uow.targets.upsert(event)
        with self.uow() as uow:
            self.assertEqual(uow.targets.get(activity.id).event_status, "CANCELLED")

    def test_inbox_attendance_and_registration(self):
        event_id, person, target = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
        with self.uow() as uow:
            self.assertTrue(uow.inbox.claim(event_id))
            uow.attendances.record(person, target, NOW)
            uow.attendances.record(person, target, NOW)  # idempotente
        with self.uow() as uow:
            self.assertFalse(uow.inbox.claim(event_id))
            self.assertTrue(uow.attendances.exists(person, target))
        reg = uuid.uuid4()
        with self.uow() as uow:
            uow.registrations.upsert(RegistrationProjection(id=reg, participant_id=person, target_id=target,
                                                            status="cancelled", source_occurred_at=NOW))
            # confirmação antiga chegando depois não ressuscita a inscrição
            uow.registrations.upsert(RegistrationProjection(id=reg, participant_id=person, target_id=target,
                                                            status="confirmed",
                                                            source_occurred_at=NOW - timedelta(seconds=5)))
        with self.uow() as uow:
            self.assertFalse(uow.registrations.has_confirmed(person, target))

    def test_candidate_query_uses_profile_registration_and_target_specific_attendance(self):
        target, other_target = uuid.uuid4(), uuid.uuid4()
        eligible, no_attendance, no_registration = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
        with self.uow() as uow:
            for person in [eligible, no_attendance, no_registration]:
                uow.profiles.upsert(UserProfile(
                    id=person, name="Ana", email=f"{person}@example.com", source_updated_at=NOW))
            for person in [eligible, no_attendance]:
                uow.registrations.upsert(RegistrationProjection(
                    id=uuid.uuid4(), participant_id=person, target_id=target,
                    status="confirmed", source_occurred_at=NOW))
            uow.attendances.record(eligible, target, NOW)
            uow.attendances.record(no_registration, target, NOW)
            uow.attendances.record(no_attendance, other_target, NOW)
        with self.uow() as uow:
            self.assertEqual([person.id for person in uow.profiles.candidates(target)], [eligible])
            uow.profiles.upsert(UserProfile(
                id=eligible, name="Nome novo", email="novo@example.com", source_updated_at=NOW + timedelta(seconds=1)))
            uow.profiles.upsert(UserProfile(
                id=eligible, name="Nome antigo", email="antigo@example.com", source_updated_at=NOW))
        with self.uow() as uow:
            self.assertEqual(uow.profiles.get(eligible).name, "Nome novo")

    def test_issue_end_to_end_with_sql_and_concurrency(self):
        event = make_event()
        activity = make_activity(event)
        person = uuid.uuid4()
        with self.uow() as uow:
            uow.targets.upsert(event)
            uow.targets.upsert(activity)
            uow.attendances.record(person, activity.id, NOW)
            uow.profiles.upsert(UserProfile(id=person, name="Ana Souza", email="ana@example.com",
                                           source_updated_at=NOW))
            uow.registrations.upsert(RegistrationProjection(
                id=uuid.uuid4(), participant_id=person, target_id=activity.id,
                status="confirmed", source_occurred_at=NOW))
        service = IssueCertificateService(
            self.uow, EligibilityPolicyFactory.create(EligibilityMode.ATTENDANCE), CrockfordCodeGenerator(),
            PillowCertificateRenderer(), OutboxWriter(), "http://gw.test", clock=lambda: NOW)
        actor = organizer(ORG)
        results, errors = [], []

        def issue():
            try:
                results.append(service.execute(actor, IssueCertificateCommand(person, activity.id)))
            except Exception as error:  # pragma: no cover - falha reportada abaixo
                errors.append(error)

        threads = [threading.Thread(target=issue) for _ in range(8)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual(errors, [])
        self.assertEqual(len({r.certificate.id for r in results}), 1, "emissões concorrentes geraram duplicatas")
        self.assertEqual(sum(r.created for r in results), 1)

        cert_id = results[0].certificate.id
        queries = CertificateQueryService(self.uow)
        with_image = queries.get(Actor(person), cert_id, with_image=True)
        self.assertTrue(with_image.image_png.startswith(b"\x89PNG"))
        validation = ValidateCertificateService(self.uow, CrockfordCodeGenerator())
        self.assertTrue(validation.validate(with_image.code).valid)
        from sqlalchemy import text
        with self.engine.connect() as connection:
            outbox = connection.execute(text(
                "SELECT event_type, envelope->'payload'->>'code' FROM outbox_events WHERE aggregate_id = :id"),
                {"id": cert_id}).all()
        self.assertEqual(outbox, [("certificate.issued", with_image.code)])
        removal = DeleteCertificateService(self.uow, OutboxWriter())
        with self.assertRaises(NotFound):
            removal.execute(organizer(OTHER_ORG), cert_id)
        removal.execute(actor, cert_id)
        self.assertFalse(validation.validate(with_image.code).valid)
        with self.assertRaises(NotFound):
            queries.get(Actor(person), cert_id, with_image=True)
        replacement = service.execute(actor, IssueCertificateCommand(person, activity.id))
        self.assertTrue(replacement.created)
        self.assertNotEqual(replacement.certificate.id, cert_id)
        self.assertNotEqual(replacement.certificate.code, with_image.code)
        with self.engine.connect() as connection:
            deleted_events = connection.execute(text(
                "SELECT event_type FROM outbox_events WHERE aggregate_id = :id ORDER BY id"),
                {"id": cert_id}).scalars().all()
        self.assertEqual(deleted_events, ["certificate.issued", "certificate.deleted"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
