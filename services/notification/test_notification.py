"""Tests use real migrations in an isolated PostgreSQL schema and a controlled SMTP sender."""
import asyncio
import json
import os
import smtplib
import unittest
import uuid
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from threading import Event

from alembic.config import Config
from alembic.migration import MigrationContext
from alembic.operations import Operations
from alembic.script import ScriptDirectory
from pydantic import ValidationError
from sqlalchemy import create_engine, text

from app.config import Settings
from app.delivery import Delivery, SmtpSender
from app.projection import Profile, Projector
from app.workers import Workers

NOW = datetime(2026, 11, 13, 12, tzinfo=timezone.utc)
DATABASE = os.environ.get("DATABASE_URL")


def envelope(kind, payload, occurred=NOW):
    return {"eventId": str(uuid.uuid4()), "type": kind, "version": 1,
            "occurredAt": occurred.isoformat(), "payload": payload, "traceparent": None}


class Sender:
    def __init__(self):
        self.messages = []
        self.error = None

    def send(self, message):
        if self.error:
            raise self.error
        self.messages.append(message)


class ContractTests(unittest.TestCase):
    def test_health_and_not_found_problem_contract(self):
        from app.main import app

        async def request(path):
            messages = []

            async def receive():
                return {"type": "http.request", "body": b"", "more_body": False}

            async def send(message):
                messages.append(message)

            await app({"type": "http", "asgi": {"version": "3.0"}, "method": "GET",
                       "path": path, "raw_path": path.encode(), "scheme": "http",
                       "query_string": b"", "root_path": "", "server": ("test", 80),
                       "client": ("test", 1), "http_version": "1.1", "headers": []}, receive, send)
            start = next(item for item in messages if item["type"] == "http.response.start")
            body = json.loads(b"".join(item.get("body", b"") for item in messages if item["type"] == "http.response.body"))
            return start, body

        start, body = asyncio.run(request("/health"))
        self.assertEqual(start["status"], 200)
        self.assertEqual(body["service"], "notification")
        start, body = asyncio.run(request("/unknown"))
        self.assertEqual(start["status"], 404)
        self.assertEqual(dict(start["headers"])[b"content-type"], b"application/problem+json")
        self.assertEqual(body["status"], 404)

    def test_mailbox_accepts_demo_domain_and_rejects_header_injection(self):
        settings = Settings(smtp_from="noreply@eventhub.local")
        self.assertEqual(settings.smtp_from, "noreply@eventhub.local")
        for email in ("user@example.com\nBcc: other@example.com", "a@example.com,other@example.com", "invalid"):
            with self.assertRaises(ValidationError):
                Profile(id=uuid.uuid4(), name="Ana", email=email, updatedAt=NOW)

    def test_smtp_partial_refusal_is_not_reported_as_success(self):
        from unittest.mock import patch
        with patch("app.delivery.smtplib.SMTP") as smtp:
            smtp.return_value.__enter__.return_value.send_message.return_value = {"user@example.com": (550, b"no")}
            with self.assertRaises(smtplib.SMTPRecipientsRefused):
                SmtpSender(Settings()).send(None)

    def test_ack_only_after_persistent_dispatch(self):
        class Channel:
            def __init__(self):
                self.acks = []

            def basic_ack(self, tag):
                self.acks.append(tag)

        class ProjectorStub:
            def dispatch(self, raw):
                raise ValueError("invalido")

        from types import SimpleNamespace
        channel = Channel()
        channel.basic_nack = lambda tag, requeue: None
        worker = Workers(Settings(), ProjectorStub(), None)
        worker.stopped.set()
        worker.consume(channel, SimpleNamespace(delivery_tag=1), None, b"{}")
        self.assertEqual(channel.acks, [])


@unittest.skipUnless(DATABASE, "DATABASE_URL obrigatorio para os testes PostgreSQL")
class NotificationTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.schema = "test_notification_" + uuid.uuid4().hex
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
            db.execute(text("TRUNCATE notifications, processed_events, registrations, targets, profiles, cancellations"))
            db.execute(text("UPDATE notification_settings SET notify_since=:date"), {"date": NOW - timedelta(hours=1)})
        self.projector = Projector(self.engine)
        self.sender = Sender()
        self.delivery = Delivery(self.engine, Settings(), self.sender)
        self.person, self.target, self.reg = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()

    def publish(self, kind, payload, occurred=NOW):
        message = envelope(kind, payload, occurred)
        self.projector.dispatch(message)
        return message

    def profile(self, email="ana@example.com", occurred=NOW):
        return self.publish("identity.user.updated", {"id": str(self.person), "name": "Ana",
                            "email": email, "updatedAt": occurred.isoformat()}, occurred)

    def target_message(self, status="PUBLISHED", occurred=NOW, title="Congresso"):
        return self.publish("catalog.event.updated", {"event": {"id": str(self.target), "title": title,
                            "status": status, "updated_at": occurred.isoformat()}}, occurred)

    def registration(self, kind="registration.confirmed", status="confirmed", occurred=NOW, activity=None):
        return self.publish(kind, {"id": str(self.reg), "participantId": str(self.person),
                                  "eventId": str(self.target), "activityId": str(activity) if activity else None,
                                  "status": status, "createdAt": (NOW - timedelta(minutes=10)).isoformat()}, occurred)

    def jobs(self):
        with self.engine.connect() as db:
            return [dict(row) for row in db.execute(text("SELECT * FROM notifications ORDER BY created_at, id")).mappings()]

    def due(self):
        with self.engine.begin() as db:
            db.execute(text("UPDATE notifications SET next_attempt_at=now()-interval '1 second' WHERE sent_at IS NULL"))

    def deliver_all(self):
        while self.delivery.deliver_one():
            pass

    def test_confirmation_contains_real_recipient_title_and_links(self):
        self.profile()
        self.target_message()
        self.registration()
        self.deliver_all()
        message = self.sender.messages[0]
        self.assertEqual(str(message["To"]), "ana@example.com")
        self.assertIn("Inscrição confirmada: Congresso", str(message["Subject"]))
        self.assertIn("/app/inscricoes", message.get_body(preferencelist=("plain",)).get_content())
        self.assertEqual(self.jobs()[0]["status"], "sent")

    def test_duplicate_event_and_semantic_duplicate_send_only_one_email(self):
        self.profile()
        self.target_message()
        message = self.registration()
        self.assertFalse(self.projector.dispatch(message))
        message["eventId"] = str(uuid.uuid4())
        self.projector.dispatch(message)
        self.deliver_all()
        self.assertEqual(len(self.sender.messages), 1)
        self.assertFalse(Delivery(self.engine, Settings(), self.sender).deliver_one())

    def test_history_is_projected_but_never_emailed_and_replay_is_silent(self):
        self.profile()
        self.target_message()
        self.registration(occurred=NOW - timedelta(days=1))
        self.registration("registration.updated")
        self.assertEqual(self.jobs(), [])
        with self.engine.connect() as db:
            self.assertEqual(db.execute(text("SELECT count(*) FROM registrations")).scalar_one(), 1)
        self.registration("registration.cancelled", "cancelled", NOW + timedelta(seconds=1))
        self.deliver_all()
        self.assertEqual(len(self.sender.messages), 1)

    def test_missing_dependencies_are_persisted_without_losing_message(self):
        self.registration()
        self.delivery.deliver_one()
        self.assertEqual(self.jobs()[0]["status"], "waiting")
        self.assertEqual(self.jobs()[0]["attempts"], 0)
        self.profile()
        self.target_message()
        self.due()
        self.deliver_all()
        self.assertEqual(len(self.sender.messages), 1)

    def test_smtp_failure_has_backoff_and_survives_worker_restart(self):
        self.profile()
        self.target_message()
        self.registration()
        self.sender.error = OSError("SMTP desligado")
        self.delivery.deliver_one()
        row = self.jobs()[0]
        self.assertEqual(row["status"], "retry")
        self.assertEqual(row["attempts"], 1)
        self.assertIsNone(row["sent_at"])
        self.assertFalse(self.delivery.deliver_one())
        self.sender.error = None
        self.due()
        Delivery(self.engine, Settings(), self.sender).deliver_one()
        self.assertEqual(self.jobs()[0]["attempts"], 2)
        self.assertEqual(self.jobs()[0]["status"], "sent")

    def test_skip_locked_prevents_two_workers_sending_same_job(self):
        self.profile()
        self.target_message()
        self.registration()
        started, release = Event(), Event()

        class BlockingSender:
            def send(self, message):
                started.set()
                if not release.wait(10):
                    raise TimeoutError("test synchronization")

        first = Delivery(self.engine, Settings(), BlockingSender())
        with ThreadPoolExecutor(max_workers=2) as pool:
            pending = pool.submit(first.deliver_one)
            try:
                self.assertTrue(started.wait(5))
                self.assertFalse(self.delivery.deliver_one())
            finally:
                release.set()
            self.assertTrue(pending.result(timeout=10))
        self.assertEqual(self.jobs()[0]["attempts"], 1)

    def test_out_of_order_profile_and_target_do_not_regress(self):
        self.profile("new@example.com", NOW + timedelta(minutes=1))
        self.profile("old@example.com")
        self.target_message(title="Atual", occurred=NOW + timedelta(minutes=1))
        self.target_message(title="Antigo")
        self.registration()
        self.deliver_all()
        self.assertEqual(str(self.sender.messages[0]["To"]), "new@example.com")
        self.assertIn("Atual", str(self.sender.messages[0]["Subject"]))

    def test_payment_before_registration_waits_then_uses_order_projection(self):
        self.profile()
        self.target_message()
        payment = {"registrationId": str(self.reg), "paymentId": str(uuid.uuid4()), "amountCents": 2550, "currency": "BRL"}
        self.publish("payment.confirmed", payment)
        self.delivery.deliver_one()
        self.assertEqual(self.jobs()[0]["status"], "waiting")
        self.publish("registration.payment.requested", {"registrationId": str(self.reg), "participantId": str(self.person),
                     "eventId": str(self.target), "targetId": str(self.target), "amountCents": 2550, "currency": "BRL",
                     "checkoutUrl": "http://localhost:8080/provider/checkout/chk_1"})
        self.due()
        self.deliver_all()
        self.assertEqual(len(self.sender.messages), 2)
        approved = next(message for message in self.sender.messages if "aprovado" in str(message["Subject"]))
        self.assertIn("R$ 25,50", approved.get_body(preferencelist=("plain",)).get_content())
        pending = next(message for message in self.sender.messages if "pendente" in str(message["Subject"]))
        self.assertIn("Pagar: http://localhost:8080/provider/checkout/chk_1",
                      pending.get_body(preferencelist=("plain",)).get_content())
        self.publish("payment.confirmed", payment)
        self.deliver_all()
        self.assertEqual(len(self.sender.messages), 2)

    def test_certificate_deletion_and_new_emission_have_distinct_notifications(self):
        self.profile()
        payload = {"certificateId": str(uuid.uuid4()), "participantId": str(self.person),
                   "targetId": str(self.target), "title": "Congresso", "code": "abc123"}
        self.publish("certificate.issued", payload)
        self.publish("certificate.issued", payload)
        self.publish("certificate.deleted", payload)
        payload["certificateId"] = str(uuid.uuid4())
        payload["code"] = "new123"
        self.publish("certificate.issued", payload)
        self.deliver_all()
        self.assertEqual(len(self.sender.messages), 3)
        self.assertTrue(any("/validate/new123" in m.get_body(preferencelist=("plain",)).get_content()
                            for m in self.sender.messages))

    def test_checkin_business_dedup_independent_of_event_id(self):
        self.profile()
        self.target_message()
        payload = {"participantId": str(self.person), "targetId": str(self.target)}
        self.publish("attendance.checked_in", payload)
        self.publish("attendance.checked_in", payload)
        self.deliver_all()
        self.assertEqual(len(self.sender.messages), 1)

    def test_cancelled_event_fanout_deduplicates_event_and_activity_members(self):
        self.profile()
        self.target_message()
        self.registration("registration.updated")
        self.reg = uuid.uuid4()
        self.registration("registration.updated", activity=uuid.uuid4())
        self.publish("catalog.event.cancelled", {"event": {"id": str(self.target), "title": "Congresso", "status": "CANCELLED"}})
        self.deliver_all()
        self.assertEqual(len(self.sender.messages), 1)
        self.assertIn("Evento cancelado", str(self.sender.messages[0]["Subject"]))

    def test_cancelled_event_before_registration_cancellation_still_notifies(self):
        self.profile()
        self.publish("catalog.event.cancelled", {"event": {"id": str(self.target), "title": "Congresso", "status": "CANCELLED"}})
        self.registration("registration.cancelled", "cancelled", NOW + timedelta(seconds=1))
        self.deliver_all()
        self.assertEqual(len(self.sender.messages), 2)

    def test_cancelled_event_does_not_notify_old_cancelled_or_future_registration(self):
        self.profile()
        self.registration("registration.updated", "cancelled", NOW - timedelta(minutes=1))
        self.publish("catalog.event.cancelled", {"event": {"id": str(self.target), "title": "Congresso", "status": "CANCELLED"}})
        self.assertEqual(self.jobs(), [])
        self.registration("registration.updated", "cancelled", NOW + timedelta(seconds=1))
        self.assertEqual(self.jobs(), [])
        self.publish("registration.updated", {"id": str(uuid.uuid4()), "participantId": str(self.person),
                     "eventId": str(self.target), "status": "confirmed",
                     "createdAt": (NOW + timedelta(minutes=1)).isoformat()}, NOW + timedelta(minutes=1))
        self.assertEqual(self.jobs(), [])

    def test_all_registration_and_payment_outcomes_have_templates(self):
        self.profile()
        self.target_message()
        for state in ("confirmed", "cancelled", "expired", "declined", "waitlisted"):
            self.registration(f"registration.{state}", state)
        self.registration("registration.promoted", "pending_catalog")
        for outcome in ("confirmed", "declined", "refunded"):
            self.publish(f"payment.{outcome}", {"paymentId": str(uuid.uuid4()), "registrationId": str(self.reg),
                         "amountCents": 2550, "currency": "BRL"})
        self.deliver_all()
        self.assertEqual(len(self.sender.messages), 9)

    def test_invalid_payload_rolls_back_inbox_and_invalid_money_is_rejected(self):
        with self.assertRaises(ValueError):
            self.projector.dispatch([])
        message = envelope("registration.confirmed", {"id": "invalid"})
        with self.assertRaises(ValidationError):
            self.projector.dispatch(message)
        with self.engine.connect() as db:
            self.assertEqual(db.execute(text("SELECT count(*) FROM processed_events")).scalar_one(), 0)
        with self.assertRaises(ValidationError):
            self.publish("payment.confirmed", {"registrationId": str(self.reg), "paymentId": str(uuid.uuid4()),
                         "amountCents": 0, "currency": "BRL"})
        with self.assertRaises(ValidationError):
            # Contrato antigo, com valor em reais, não é aceito em silêncio.
            self.publish("payment.confirmed", {"registrationId": str(self.reg), "paymentId": str(uuid.uuid4()),
                         "amount": 25.50, "currency": "BRL"})

    def test_template_escapes_html_and_subject_newlines(self):
        self.profile()
        self.target_message(title="<script>alert(1)</script>\nBcc: other@example.com")
        self.registration()
        self.deliver_all()
        message = self.sender.messages[0]
        self.assertNotIn("\n", str(message["Subject"]))
        self.assertIsNone(message["Bcc"])
        html = message.get_body(preferencelist=("html",)).get_content()
        self.assertNotIn("<script>", html)
        self.assertIn("&lt;script&gt;", html)


if __name__ == "__main__":
    unittest.main(verbosity=2)
