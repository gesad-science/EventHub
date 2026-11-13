from datetime import datetime, timezone


def aware(dt: datetime) -> datetime:
    """Garante datetime com fuso (UTC)."""
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def utcnow() -> datetime:
    return datetime.now(timezone.utc)
