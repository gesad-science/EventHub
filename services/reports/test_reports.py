"""Projeções e indicadores usando as migrações reais num schema PostgreSQL isolado."""
import asyncio
import json
import os
import unittest
import uuid
from datetime import datetime, timedelta, timezone

from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from sqlalchemy import create_engine, text

from app.main import create_app
from app.projection import Projector
from app.repository import DashboardRepository, rate
from app.schemas import Dashboard

NOW = datetime(2026, 11, 13, 12, tzinfo=timezone.utc)
DATABASE = os.environ.get("DATABASE_URL")


def envelope(kind, payload, occurred=NOW):
    return {"eventId": str(uuid.uuid4()), "type": kind, "version": 1,
            "occurredAt": occurred.isoformat(), "traceparent": None, "payload": payload}


async def request(app, headers=None):
    messages = []
    sent = False

    async def receive():
        nonlocal sent
        if not sent:
            sent = True
            return {"type": "http.request", "body": b"", "more_body": False}
        await asyncio.sleep(10)
        return {"type": "http.disconnect"}

    async def send(message):
        messages.append(message)

    await app({"type": "http", "asgi": {"version": "3.0"}, "method": "GET",
               "path": "/api/v1/reports/dashboard", "raw_path": b"/api/v1/reports/dashboard",
               "scheme": "http", "query_string": b"", "root_path": "",
               "server": ("test", 80), "client": ("test", 1), "http_version": "1.1",
               "headers": [(key.encode(), value.encode()) for key, value in (headers or {}).items()]},
              receive, send)
    start = next(item for item in messages if item["type"] == "http.response.start")
    body = b"".join(item.get("body", b"") for item in messages if item["type"] == "http.response.body")
    return start["status"], dict(start["headers"]), json.loads(body)


class RateTests(unittest.TestCase):
    def test_empty_and_exact_rate(self):
        self.assertEqual(rate(0, 0), 0)
        self.assertEqual(rate(1, 3), 33.33)


@unittest.skipUnless(DATABASE, "DATABASE_URL é obrigatório para os testes PostgreSQL")
class ReportsTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.schema = "test_reports_" + uuid.uuid4().hex
        cls.admin = create_engine(DATABASE)
        with cls.admin.begin() as db:
            db.execute(text(f'CREATE SCHEMA "{cls.schema}"'))
        cls.engine = create_engine(DATABASE, connect_args={"options": f"-csearch_path={cls.schema} -ctimezone=UTC"})
        with cls.engine.begin() as db:
            with Operations.context(MigrationContext.configure(db)):
                for revision in reversed(list(ScriptDirectory.from_config(Config("alembic.ini")).walk_revisions())):
                    revision.module.upgrade()

    @classmethod
    def tearDownClass(cls):
        cls.engine.dispose()
        with cls.admin.begin() as db:
            db.execute(text(f'DROP SCHEMA "{cls.schema}" CASCADE'))
        cls.admin.dispose()

    def setUp(self):
        with self.engine.begin() as db:
            db.execute(text("TRUNCATE targets, seats, registrations, attendances, payments, payment_orders, certificates, processed_events"))
        self.projector = Projector(self.engine)
        self.repo = DashboardRepository(self.engine)
        self.org, self.event, self.person = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()

    def publish(self, kind, payload, occurred=NOW):
        message = envelope(kind, payload, occurred)
        self.projector.dispatch(message)
        return message

    def target(self, target=None, kind="event", org=None, capacity=10, occupied=2, status=None):
        target = target or self.event
        entity = {"id": str(target), "event_id": str(self.event), "organization_id": str(org or self.org),
                  "title": "Congresso" if kind == "event" else "Oficina", "status": status or (
                      "PUBLISHED" if kind == "event" else "SCHEDULED"),
                  "starts_at": (NOW - timedelta(days=1)).isoformat(), "ends_at": (NOW + timedelta(days=1)).isoformat(),
                  "updated_at": NOW.isoformat(), "capacity": capacity, "seats_taken": occupied,
                  "seats_reserved": 0}
        return self.publish(f"catalog.{kind}.updated", {kind: entity, "organizationId": str(org or self.org)})

    def registration(self, target=None, kind="event", status="confirmed", created=NOW):
        reg = uuid.uuid4()
        self.publish("registration.updated", {
            "id": str(reg), "participantId": str(self.person), "eventId": str(self.event),
            "kind": kind, "activityId": str(target) if kind == "activity" else None,
            "status": status, "createdAt": created.isoformat()})
        return reg

    def attendance(self, target=None, checked=NOW):
        return self.publish("attendance.checked_in", {"participantId": str(self.person),
                            "targetId": str(target or self.event), "checkedInAt": checked.isoformat()})

    def payment(self, reg, payment_id, status="confirmed", amount_cents=2550, occurred=NOW):
        return self.publish(f"payment.{status}", {"registrationId": str(reg), "paymentId": str(payment_id),
                            "amountCents": amount_cents, "currency": "BRL"}, occurred)

    def certificate(self, certificate_id=None, target=None, org=None, deleted=False, occurred=NOW):
        return self.publish("certificate.deleted" if deleted else "certificate.issued", {
            "certificateId": str(certificate_id or uuid.uuid4()), "participantId": str(self.person),
            "targetId": str(target or self.event), "organizationId": str(org or self.org),
            "issuedAt": NOW.isoformat(),
        }, occurred)

    def dashboard(self):
        return self.repo.dashboard(self.org, NOW)

    def test_empty_has_exact_shape_and_thirty_zero_days(self):
        data = self.dashboard()
        Dashboard.model_validate({**data, "streamConnected": False})
        self.assertEqual(len(data["trend"]), 30)
        self.assertEqual(data["trend"][0]["date"], "2026-10-15")
        self.assertEqual(data["trend"][-1]["date"], "2026-11-13")
        self.assertEqual(data["overview"]["revenue"], 0)
        self.assertEqual(data["overview"]["occupancyRate"], 0)
        self.assertEqual(data["targets"], [])

    def test_event_and_activity_are_separate_and_tenant_isolated(self):
        self.target()
        activity = uuid.uuid4()
        self.target(activity, "activity", capacity=4, occupied=1)
        self.target(uuid.uuid4(), org=uuid.uuid4(), occupied=9)
        self.registration()
        self.registration(activity, "activity")
        self.attendance()
        self.attendance(activity)
        metrics = self.dashboard()
        self.assertEqual(metrics["overview"]["totalEvents"], 1)
        self.assertEqual(metrics["overview"]["registrations"], 1)
        self.assertEqual(metrics["overview"]["activityRegistrations"], 1)
        self.assertEqual(metrics["overview"]["activityConfirmedRegistrations"], 1)
        self.assertEqual(metrics["overview"]["activityCheckins"], 1)
        self.assertEqual(metrics["overview"]["registeredUsers"], 1)
        self.assertEqual(metrics["overview"]["checkins"], 1)
        self.assertEqual(metrics["overview"]["attendanceRate"], 100)
        self.assertEqual(metrics["overview"]["occupancyRate"], 20)
        self.assertEqual(len(metrics["targets"]), 2)
        self.assertEqual(metrics["trend"][-1]["registrations"], 1)

    def test_certificates_are_deduplicated_scoped_and_counted_per_target(self):
        self.target()
        activity = uuid.uuid4()
        self.target(activity, "activity")
        issued = self.certificate()
        self.assertFalse(self.projector.dispatch(issued))
        duplicate = {**issued, "eventId": str(uuid.uuid4())}
        self.projector.dispatch(duplicate)
        self.certificate(target=activity)
        self.certificate(org=uuid.uuid4())
        data = self.dashboard()
        self.assertEqual(data["overview"]["certificates"], 2)
        self.assertEqual({row["id"]: row["certificates"] for row in data["targets"]},
                         {self.event: 1, activity: 1})
        Dashboard.model_validate({**data, "streamConnected": True})

    def test_deleted_certificate_is_terminal_and_reissue_uses_new_id(self):
        certificate_id = uuid.uuid4()
        deleted = self.certificate(certificate_id, deleted=True, occurred=NOW + timedelta(seconds=1))
        self.certificate(certificate_id)
        self.certificate(certificate_id, occurred=NOW + timedelta(seconds=2))
        self.assertFalse(self.projector.dispatch(deleted))
        self.assertEqual(self.dashboard()["overview"]["certificates"], 0)
        self.certificate()
        self.assertEqual(self.dashboard()["overview"]["certificates"], 1)
        self.target()
        self.assertEqual(self.dashboard()["targets"][0]["certificates"], 1)

    def test_all_service_facts_join_without_double_counting_activity_or_money(self):
        self.target()
        activity = uuid.uuid4()
        self.target(activity, "activity")
        event_registration = self.registration()
        activity_registration = self.registration(activity, "activity")
        self.attendance()
        self.attendance(activity)
        self.certificate()
        self.certificate(target=activity)
        self.payment(event_registration, uuid.uuid4(), amount_cents=1000)
        self.payment(activity_registration, uuid.uuid4(), amount_cents=1550)
        data = self.dashboard()["overview"]
        self.assertEqual((data["registrations"], data["confirmedRegistrations"], data["checkins"]), (1, 1, 1))
        self.assertEqual((data["activityRegistrations"], data["activityConfirmedRegistrations"], data["activityCheckins"]), (1, 1, 1))
        self.assertEqual((data["certificates"], data["approvedPayments"], data["revenue"]), (2, 2, 25.5))

    def test_duplicates_and_out_of_order_snapshots_do_not_regress(self):
        original = self.target()
        self.assertFalse(self.projector.dispatch(original))
        older = json.loads(json.dumps(original))
        older["eventId"] = str(uuid.uuid4())
        older["payload"]["event"]["updated_at"] = (NOW - timedelta(seconds=1)).isoformat()
        older["payload"]["event"]["title"] = "Antigo"
        self.projector.dispatch(older)
        self.assertEqual(self.dashboard()["targets"][0]["title"], "Congresso")
        message = self.attendance()
        self.assertFalse(self.projector.dispatch(message))
        self.attendance()
        with self.engine.connect() as db:
            self.assertEqual(db.execute(text("SELECT count(*) FROM attendances")).scalar(), 1)

    def test_legacy_catalog_and_attendance_contracts_use_envelope_timestamp(self):
        message = self.target()
        del message["payload"]["event"]["updated_at"]
        message["eventId"] = str(uuid.uuid4())
        self.assertTrue(self.projector.dispatch(message))
        self.registration()
        self.publish("attendance.checked_in", {"userId": str(self.person), "eventId": str(self.event)})
        self.assertEqual(self.dashboard()["overview"]["checkins"], 1)
        with self.assertRaises(ValueError):
            self.publish("attendance.checked_in", {"participantId": str(self.person)})
        self.publish("registration.confirmed", {"id": str(uuid.uuid4()), "participantId": str(uuid.uuid4()),
                     "eventId": str(self.event), "status": "confirmed"})
        self.assertEqual(self.dashboard()["registrationsWithoutDate"], 1)

    def test_seats_use_revision_include_paid_reservations_and_ignore_catalog_replay(self):
        self.target()
        self.publish("registration.seats.changed", {"targetId": str(self.event), "capacity": 10,
                     "occupied": 3, "reserved": 1, "pendingPayment": 2, "revision": 8})
        self.publish("registration.seats.changed", {"targetId": str(self.event), "capacity": 10,
                     "occupied": 1, "reserved": 0, "revision": 7}, NOW + timedelta(seconds=10))
        self.target()
        metrics = self.dashboard()["overview"]
        self.assertEqual((metrics["capacity"], metrics["occupiedSeats"], metrics["reservedSeats"],
                          metrics["availableSeats"], metrics["occupancyRate"]), (10, 3, 3, 4, 30))

    def test_unlimited_and_cancelled_destinations_do_not_distort_capacity(self):
        self.target(capacity=None, occupied=20)
        self.target(uuid.uuid4(), status="CANCELLED", capacity=10, occupied=10)
        metrics = self.dashboard()["overview"]
        self.assertEqual(metrics["capacity"], 0)
        self.assertEqual(metrics["occupancyRate"], 0)
        self.assertEqual(metrics["unlimitedEvents"], 1)

    def test_payments_are_actual_money_deduplicated_and_refunds_are_net(self):
        self.target()
        reg = self.registration()
        payment_id = uuid.uuid4()
        result = self.payment(reg, payment_id)
        self.assertFalse(self.projector.dispatch(result))
        self.payment(reg, payment_id)
        self.assertEqual(self.dashboard()["overview"]["revenue"], 25.5)
        self.payment(reg, payment_id, "refunded", occurred=NOW + timedelta(seconds=2))
        self.payment(reg, payment_id, occurred=NOW + timedelta(seconds=3))
        self.assertEqual(self.dashboard()["overview"]["revenue"], 0)
        self.assertEqual(self.dashboard()["overview"]["grossRevenue"], 25.5)
        self.assertEqual(self.dashboard()["overview"]["refunds"], 25.5)
        self.assertEqual(self.dashboard()["payments"]["refunded"], 1)
        self.assertEqual(self.dashboard()["overview"]["approvedPayments"], 1)

    def test_payment_before_registration_and_catalog_is_joined_when_sources_arrive(self):
        reg = uuid.uuid4()
        payment_id = uuid.uuid4()
        self.payment(reg, payment_id, "refunded")
        self.payment(reg, payment_id, occurred=NOW - timedelta(seconds=1))
        self.assertEqual(self.dashboard()["overview"]["revenue"], 0)
        self.publish("registration.updated", {"id": str(reg), "participantId": str(self.person),
                     "eventId": str(self.event), "kind": "event", "status": "confirmed",
                     "createdAt": NOW.isoformat()})
        self.target()
        self.assertEqual(self.dashboard()["overview"]["refunds"], 25.5)

    def test_free_registration_is_not_a_payment_and_pending_orders_are_not_revenue(self):
        self.target()
        self.registration()
        reg = self.registration(status="pending_payment")
        self.publish("registration.payment.requested", {"registrationId": str(reg), "amountCents": 1000, "currency": "BRL"})
        self.assertEqual(self.dashboard()["overview"]["revenue"], 0)
        self.assertEqual(self.dashboard()["overview"]["approvedPayments"], 0)
        self.assertEqual(self.dashboard()["payments"]["pending"], 1)
        self.payment(reg, uuid.uuid4(), "declined", amount_cents=1000)
        self.assertEqual(self.dashboard()["payments"]["pending"], 0)
        self.assertEqual(self.dashboard()["payments"]["declined"], 1)

    def test_invalid_payment_rolls_back_inbox_and_projection(self):
        self.target()
        reg, payment_id = self.registration(), uuid.uuid4()
        self.payment(reg, payment_id)
        bad = envelope("payment.confirmed", {"registrationId": str(reg),
                       "paymentId": str(payment_id), "amountCents": 99900, "currency": "BRL"})
        with self.assertRaises(ValueError):
            self.projector.dispatch(bad)
        with self.engine.connect() as db:
            self.assertEqual(db.execute(text("SELECT count(*) FROM processed_events WHERE event_id=:id"),
                             {"id": bad["eventId"]}).scalar(), 0)
        self.assertEqual(self.dashboard()["overview"]["revenue"], 25.5)

    def test_recent_series_uses_original_creation_date_and_utc_boundaries(self):
        self.target()
        reg = self.registration(created=NOW - timedelta(days=31))
        self.registration(created=NOW - timedelta(days=29))
        self.registration(created=datetime(2026, 11, 12, 23, 30, tzinfo=timezone(timedelta(hours=-3))))
        self.publish("registration.updated", {"id": str(reg), "participantId": str(self.person),
                     "eventId": str(self.event), "kind": "event", "status": "cancelled"},
                     NOW + timedelta(seconds=1))
        data = self.dashboard()
        self.assertEqual(sum(point["registrations"] for point in data["trend"]), 2)
        self.assertEqual(data["trend"][0]["registrations"], 1)
        self.assertEqual(data["trend"][-1]["registrations"], 1)
        self.assertEqual(data["overview"]["registrations"], 3)

    def test_cancelled_registration_no_longer_counts_for_current_attendance(self):
        self.target()
        reg = self.registration()
        self.attendance()
        self.publish("registration.updated", {"id": str(reg), "participantId": str(self.person),
                     "eventId": str(self.event), "kind": "event", "status": "cancelled"},
                     NOW + timedelta(seconds=1))
        self.assertEqual(self.dashboard()["overview"]["checkins"], 0)
        self.assertEqual(self.dashboard()["overview"]["attendanceRate"], 0)

    def test_api_authorization_shape_and_no_cache(self):
        self.target()
        app = create_app(self.repo)
        self.assertEqual(asyncio.run(request(app))[0], 401)
        headers = {"x-user-id": str(self.person), "x-user-roles": "participant", "x-org-id": str(self.org)}
        self.assertEqual(asyncio.run(request(app, headers))[0], 403)
        headers["x-user-roles"] = "organizer"
        status, response_headers, data = asyncio.run(request(app, headers))
        self.assertEqual(status, 200)
        self.assertEqual(response_headers[b"cache-control"], b"no-store")
        self.assertEqual(data["overview"]["totalEvents"], 1)
        headers["x-org-id"] = str(uuid.uuid4())
        self.assertEqual(asyncio.run(request(app, headers))[2]["overview"]["totalEvents"], 0)
        headers["x-org-id"] = "invalid"
        self.assertEqual(asyncio.run(request(app, headers))[0], 403)


if __name__ == "__main__":
    unittest.main(verbosity=2)
