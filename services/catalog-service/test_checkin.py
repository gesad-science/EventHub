import unittest
import uuid
from datetime import datetime, timedelta, timezone
from unittest.mock import MagicMock, patch

from pydantic import ValidationError

from app.checkin_validation import CheckinRequest, rejection_reason, validate_checkin
from app.models import Activity, ActivityStatus, Event, EventStatus


class CheckinRulesTest(unittest.TestCase):
    def setUp(self):
        self.start = datetime(2026, 11, 12, 12, tzinfo=timezone.utc)
        self.end = self.start + timedelta(hours=1)
        self.event = Event(id=uuid.uuid4(), organization_id=uuid.uuid4(),
                           status=EventStatus.PUBLISHED, starts_at=self.start, ends_at=self.end)
        self.activity = Activity(id=uuid.uuid4(), event_id=self.event.id,
                                 status=ActivityStatus.SCHEDULED, starts_at=self.start, ends_at=self.end)
        self.request = CheckinRequest(
            requestId=uuid.uuid4(), registrationId=uuid.uuid4(), participantId=uuid.uuid4(),
            eventId=self.event.id, targetId=self.event.id, organizationId=self.event.organization_id,
            kind="event", requestedAt=self.start,
        )

    def reason(self, now):
        return rejection_reason(self.request, self.event,
                                self.activity if self.request.kind == "activity" else None, now)

    def test_inclusive_start_and_exclusive_end(self):
        self.assertIsNotNone(self.reason(self.start - timedelta(microseconds=1)))
        self.assertIsNone(self.reason(self.start))
        self.assertIsNone(self.reason(self.end - timedelta(microseconds=1)))
        self.assertIsNotNone(self.reason(self.end))
        self.assertIsNotNone(self.reason(self.end + timedelta(microseconds=1)))

    def test_request_outside_window_or_future_is_rejected(self):
        self.request.requestedAt = self.start - timedelta(seconds=1)
        self.assertIsNotNone(self.reason(self.start))
        self.request.requestedAt = self.start + timedelta(seconds=1)
        self.assertIsNotNone(self.reason(self.start))

    def test_inactive_or_wrong_organization_event(self):
        for status in [EventStatus.DRAFT, EventStatus.CANCELLED]:
            self.event.status = status
            self.assertIsNotNone(self.reason(self.start))
        self.event.status = EventStatus.PUBLISHED
        self.request.organizationId = uuid.uuid4()
        self.assertIsNotNone(self.reason(self.start))
        self.assertIsNotNone(rejection_reason(self.request, None, None, self.start))

    def test_activity_has_independent_presence_but_must_be_in_its_window(self):
        self.request.kind = "activity"
        self.request.targetId = self.activity.id
        self.assertIsNone(self.reason(self.start))
        self.activity.starts_at = self.start + timedelta(minutes=10)
        self.assertIsNotNone(self.reason(self.start))
        self.activity.starts_at = self.start
        self.activity.ends_at = self.start + timedelta(minutes=10)
        self.assertIsNotNone(self.reason(self.start + timedelta(minutes=10)))

    def test_activity_parent_must_be_active_and_related(self):
        self.request.kind = "activity"
        self.request.targetId = self.activity.id
        self.activity.event_id = uuid.uuid4()
        self.assertIsNotNone(self.reason(self.start))
        self.activity.event_id = self.event.id
        self.activity.status = ActivityStatus.CANCELLED
        self.assertIsNotNone(self.reason(self.start))
        self.activity.status = ActivityStatus.SCHEDULED
        self.event.status = EventStatus.CANCELLED
        self.assertIsNotNone(self.reason(self.start))

    def test_target_mismatch_or_missing_activity(self):
        self.request.targetId = uuid.uuid4()
        self.assertIsNotNone(self.reason(self.start))
        self.request.kind = "activity"
        self.assertIsNotNone(rejection_reason(self.request, self.event, None, self.start))

    def test_response_is_correlated_and_written_in_callers_transaction(self):
        now = datetime.now(timezone.utc)
        self.event.starts_at = now - timedelta(minutes=1)
        self.event.ends_at = now + timedelta(minutes=1)
        self.request.requestedAt = now - timedelta(seconds=1)
        db = MagicMock()
        db.scalar.return_value = self.event
        envelope = {"eventId": str(self.request.requestId), "payload": self.request.model_dump(mode="json"),
                    "traceparent": None}
        with patch("app.checkin_validation.record_message") as record:
            validate_checkin(db, envelope)
            self.assertEqual(record.call_args.args[2], "catalog.checkin.accepted")
            self.assertEqual(record.call_args.args[3]["registrationId"], str(self.request.registrationId))
            self.assertEqual(record.call_args.args[3]["requestId"], envelope["eventId"])
            self.assertIsNone(record.call_args.args[3]["reason"])
            db.commit.assert_not_called()
        self.event.status = EventStatus.CANCELLED
        with patch("app.checkin_validation.record_message") as record:
            validate_checkin(db, envelope)
            self.assertEqual(record.call_args.args[2], "catalog.checkin.rejected")
            self.assertTrue(record.call_args.args[3]["reason"])

    def test_invalid_correlation_and_timezone_are_explicit_errors(self):
        envelope = {"eventId": str(uuid.uuid4()), "payload": self.request.model_dump(mode="json")}
        with self.assertRaises(ValueError):
            validate_checkin(MagicMock(), envelope)
        envelope["payload"]["requestedAt"] = "2026-11-12T12:00:00"
        with self.assertRaises(ValidationError):
            validate_checkin(MagicMock(), envelope)

    def test_echo_preserves_go_nanosecond_timestamp_for_correlation(self):
        now = datetime.now(timezone.utc)
        self.event.starts_at, self.event.ends_at = now - timedelta(minutes=1), now + timedelta(minutes=1)
        timestamp = (now - timedelta(seconds=1)).strftime("%Y-%m-%dT%H:%M:%S") + ".123456789Z"
        payload = {**self.request.model_dump(mode="json"), "requestedAt": timestamp}
        db = MagicMock()
        db.scalar.return_value = self.event
        with patch("app.checkin_validation.record_message") as record:
            validate_checkin(db, {"eventId": str(self.request.requestId), "payload": payload})
            self.assertEqual(record.call_args.args[2], "catalog.checkin.accepted")
            self.assertEqual(record.call_args.args[3]["requestedAt"], timestamp)


if __name__ == "__main__":
    unittest.main()
