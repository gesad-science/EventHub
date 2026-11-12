import re
import unicodedata
import uuid


def slugify(text: str) -> str:
    text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    text = re.sub(r"[^a-zA-Z0-9]+", "-", text).strip("-").lower()
    return f"{text[:80] or 'evento'}-{uuid.uuid4().hex[:6]}"


def aware(dt):
    """Garante datetime com fuso (UTC) — defensivo contra drivers que o descartam."""
    from datetime import timezone
    return dt if dt is None or dt.tzinfo else dt.replace(tzinfo=timezone.utc)
