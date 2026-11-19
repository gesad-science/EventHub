import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal

from sqlalchemy import Engine, text


def rate(value: int, total: int) -> float:
    return round(value * 100 / total, 2) if total else 0


class DashboardRepository:
    def __init__(self, engine: Engine):
        self.engine = engine

    def dashboard(self, organization_id: uuid.UUID, now: datetime | None = None) -> dict:
        now = now or datetime.now(timezone.utc)
        today = now.astimezone(timezone.utc).date()
        start = today - timedelta(days=29)
        params = dict(org=organization_id,
                      start=datetime.combine(start, datetime.min.time(), timezone.utc),
                      end=datetime.combine(today + timedelta(days=1), datetime.min.time(), timezone.utc))
        with self.engine.connect().execution_options(isolation_level="REPEATABLE READ") as db:
            with db.begin():
                targets = db.execute(text("""
                    WITH registrations_by_target AS (
                      SELECT target_id, count(*)::int AS registrations,
                        count(*) FILTER (WHERE status='confirmed')::int AS confirmed,
                        count(*) FILTER (WHERE status='waitlisted')::int AS waitlisted
                      FROM registrations GROUP BY target_id
                    ), attendance_by_target AS (
                      SELECT a.target_id, count(*)::int AS checkins FROM attendances a
                      WHERE EXISTS (SELECT 1 FROM registrations r WHERE r.target_id=a.target_id
                        AND r.participant_id=a.participant_id AND r.status='confirmed')
                      GROUP BY a.target_id
                    ), certificates_by_target AS (
                      SELECT target_id, count(*)::int AS certificates FROM certificates
                      WHERE organization_id=:org AND NOT deleted GROUP BY target_id
                    )
                    SELECT t.id, t.event_id AS "eventId", t.kind, t.title, t.status,
                      t.starts_at AS "startsAt", t.ends_at AS "endsAt",
                      t.status IN ('PUBLISHED', 'SCHEDULED') AND parent.status='PUBLISHED' AS active,
                      s.capacity, coalesce(s.occupied, 0) AS occupied, coalesce(s.reserved, 0) AS reserved,
                      CASE WHEN s.capacity IS NOT NULL THEN s.capacity-s.occupied-s.reserved END AS available,
                      coalesce(r.registrations, 0) AS registrations,
                      coalesce(r.confirmed, 0) AS "confirmedRegistrations",
                      coalesce(r.waitlisted, 0) AS waitlisted, coalesce(a.checkins, 0) AS checkins,
                      coalesce(c.certificates, 0) AS certificates
                    FROM targets t JOIN targets parent ON parent.id=t.event_id
                    LEFT JOIN seats s ON s.target_id=t.id
                    LEFT JOIN registrations_by_target r ON r.target_id=t.id
                    LEFT JOIN attendance_by_target a ON a.target_id=t.id
                    LEFT JOIN certificates_by_target c ON c.target_id=t.id
                    WHERE t.organization_id=:org AND t.status<>'DELETED'
                    ORDER BY t.starts_at DESC, t.id
                """), params).mappings().all()
                payments = db.execute(text("""
                    SELECT p.status, count(*)::int AS count, sum(p.amount) AS amount
                    FROM payments p JOIN registrations r ON r.id=p.registration_id
                    JOIN targets t ON t.id=r.target_id
                    WHERE t.organization_id=:org GROUP BY p.status
                """), params).mappings().all()
                pending = db.execute(text("""
                    SELECT count(*)::int FROM payment_orders p JOIN registrations r ON r.id=p.registration_id
                    JOIN targets t ON t.id=r.target_id WHERE t.organization_id=:org
                      AND r.status='pending_payment'
                      AND NOT EXISTS (SELECT 1 FROM payments result WHERE result.registration_id=r.id)
                """), params).scalar_one()
                registrations = db.execute(text("""
                    SELECT (r.created_at AT TIME ZONE 'UTC')::date AS day, count(*)::int AS count
                    FROM registrations r JOIN targets t ON t.id=r.target_id
                    WHERE t.organization_id=:org AND r.kind='event'
                      AND r.created_at >= :start AND r.created_at < :end
                    GROUP BY day
                """), params).mappings().all()
                checkins = db.execute(text("""
                    SELECT (a.checked_in_at AT TIME ZONE 'UTC')::date AS day, count(*)::int AS count
                    FROM attendances a JOIN targets t ON t.id=a.target_id
                    WHERE t.organization_id=:org AND t.kind='event'
                      AND a.checked_in_at >= :start AND a.checked_in_at < :end
                      AND EXISTS (SELECT 1 FROM registrations r WHERE r.target_id=a.target_id
                        AND r.participant_id=a.participant_id AND r.status='confirmed')
                    GROUP BY day
                """), params).mappings().all()
                users = db.execute(text("""
                    SELECT count(DISTINCT r.participant_id)::int FROM registrations r
                    JOIN targets t ON t.id=r.target_id
                    WHERE t.organization_id=:org AND r.kind='event' AND r.status='confirmed'
                """), params).scalar_one()
                missing_dates = db.execute(text("""
                    SELECT count(*)::int FROM registrations r JOIN targets t ON t.id=r.target_id
                    WHERE t.organization_id=:org AND r.kind='event' AND r.created_at IS NULL
                """), params).scalar_one()
                certificates = db.execute(text("""
                    SELECT count(*)::int FROM certificates WHERE organization_id=:org AND NOT deleted
                """), params).scalar_one()
                last_projected = db.execute(text("SELECT max(processed_at) FROM processed_events")).scalar_one()
        rows = [dict(target) for target in targets]
        events = [row for row in rows if row["kind"] == "event"]
        finite = [row for row in events if row["active"] and row["capacity"] is not None]
        capacity = sum(row["capacity"] for row in finite)
        occupied = sum(row["occupied"] for row in finite)
        reserved = sum(row["reserved"] for row in finite)
        confirmed = sum(row["confirmedRegistrations"] for row in events)
        attendance = sum(row["checkins"] for row in events)
        by_status = {row["status"]: row for row in payments}
        confirmed_payments = by_status.get("confirmed", {})
        refunded = by_status.get("refunded", {})
        net = confirmed_payments.get("amount", Decimal(0))
        refunds = refunded.get("amount", Decimal(0))
        registration_days = {row["day"]: row["count"] for row in registrations}
        attendance_days = {row["day"]: row["count"] for row in checkins}
        return {
            "overview": {
                "totalEvents": len(events),
                "publishedEvents": sum(row["status"] == "PUBLISHED" for row in events),
                "registrations": sum(row["registrations"] for row in events),
                "confirmedRegistrations": confirmed, "registeredUsers": users,
                "activityRegistrations": sum(row["registrations"] for row in rows if row["kind"] == "activity"),
                "activityConfirmedRegistrations": sum(row["confirmedRegistrations"] for row in rows if row["kind"] == "activity"),
                "activityCheckins": sum(row["checkins"] for row in rows if row["kind"] == "activity"),
                "certificates": certificates,
                "occupancyRate": rate(occupied, capacity), "capacity": capacity,
                "occupiedSeats": occupied, "reservedSeats": reserved, "availableSeats": capacity - occupied - reserved,
                "unlimitedEvents": sum(row["active"] and row["capacity"] is None for row in events),
                "approvedPayments": confirmed_payments.get("count", 0) + refunded.get("count", 0),
                "revenue": float(net), "grossRevenue": float(net + refunds), "refunds": float(refunds),
                "checkins": attendance, "attendanceRate": rate(attendance, confirmed),
            },
            "trend": [
                {"date": (start + timedelta(days=index)).isoformat(),
                 "label": (start + timedelta(days=index)).strftime("%d/%m"),
                 "registrations": registration_days.get(start + timedelta(days=index), 0),
                 "checkins": attendance_days.get(start + timedelta(days=index), 0)}
                for index in range(30)
            ],
            "targets": [
                {**row, "occupancyRate": rate(row["occupied"], row["capacity"] or 0),
                 "attendanceRate": rate(row["checkins"], row["confirmedRegistrations"])}
                for row in rows
            ],
            "payments": {
                "confirmed": confirmed_payments.get("count", 0),
                "refunded": refunded.get("count", 0),
                "declined": by_status.get("declined", {}).get("count", 0), "pending": pending,
            },
            "generatedAt": now, "lastProjectedAt": last_projected,
            "registrationsWithoutDate": missing_dates, "timezone": "UTC", "periodDays": 30,
        }
