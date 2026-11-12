#!/usr/bin/env python3
"""Cria eventos de demonstração usando o gateway, sem alterar dados existentes."""
import json
import os
import sys
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone

BASE = os.environ.get("GATEWAY_URL", "http://localhost:8080").rstrip("/")
EMAIL = os.environ.get("CATALOG_ORGANIZER_EMAIL", "organizer@eventhub.local")
PASSWORD = os.environ.get("CATALOG_ORGANIZER_PASSWORD", "eventhub-demo")
SAMPLES = (
    ("EventHub Demo - Arquitetura de Software", "Arquitetura e sistemas distribuídos"),
    ("EventHub Demo - Pesquisa e Inovação", "Ciência, pesquisa e inovação"),
    ("EventHub Demo - Desenvolvimento Web", "Tecnologias e aplicações web"),
)


def request(method, path, body=None, token=None):
    headers = {"Accept": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if body is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(
        BASE + path, data=json.dumps(body).encode() if body is not None else None,
        headers=headers, method=method,
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as response:
            return json.load(response)
    except urllib.error.HTTPError as error:
        detail = error.read().decode(errors="replace")
        raise RuntimeError(f"{method} {path}: HTTP {error.code}: {detail}") from error
    except urllib.error.URLError as error:
        raise RuntimeError(f"Gateway inacessível em {BASE}: {error.reason}") from error


def main():
    token = request("POST", "/auth/login", {"email": EMAIL, "password": PASSWORD})["accessToken"]
    events = request("GET", "/api/v1/events", token=token)
    now = datetime.now(timezone.utc)
    for index, (title, description) in enumerate(SAMPLES):
        matching = [event for event in events if event["title"] == title and event["status"] != "CANCELLED"]
        if matching:
            event = matching[0]
        else:
            starts = (now + timedelta(days=30 + index * 10)).replace(hour=9, minute=0, second=0, microsecond=0)
            ends = starts + timedelta(days=1)
            event = request("POST", "/api/v1/events", {
                "title": title, "description": description, "modality": "ONLINE",
                "online_url": "https://example.com/eventhub",
                "starts_at": starts.isoformat(), "ends_at": ends.isoformat(),
                "capacity": 100, "seats_taken": 0, "price": 0,
            }, token)
        event_id = event["id"]
        if not matching:
            request("POST", f"/api/v1/events/{event_id}/activities", {
                "title": f"Oficina - {description}",
                "description": "Atividade de demonstração.",
                "starts_at": (starts + timedelta(hours=1)).isoformat(),
                "ends_at": (starts + timedelta(hours=3)).isoformat(),
                "capacity": 40, "price": "0",
                "responsibles": [{"name": "Equipe EventHub"}],
            }, token)
            request("POST", f"/api/v1/events/{event_id}/publish", token=token)
            print(f"criado: {title} ({event_id})")
        else:
            print(f"mantido: {title} ({event_id}); status: {event['status']}")


if __name__ == "__main__":
    try:
        main()
    except (RuntimeError, KeyError) as error:
        print(f"Erro ao popular catálogo: {error}", file=sys.stderr)
        sys.exit(1)
