#!/usr/bin/env python3
"""Teste do contrato de eventos no cluster, executado no pod do catálogo."""
import json
import os
import time
import urllib.error
import urllib.request
import uuid
from datetime import datetime, timedelta, timezone

import pika

BASE = os.environ.get("EVENTHUB_GATEWAY_INTERNAL", "http://traefik.eventhub.svc.cluster.local")
TRACE = "00-1234567890abcdef1234567890abcdef-1234567890abcdef-01"


def request(method, path, body=None, token=None):
    headers = {"Content-Type": "application/json", "traceparent": TRACE}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method, headers=headers)
    try:
        response = urllib.request.urlopen(req, timeout=15)
    except urllib.error.HTTPError as error:
        response = error
    with response:
        raw = response.read()
        return response.status, json.loads(raw) if raw else None


def call(method, path, expected, body=None, token=None):
    status, result = request(method, path, body, token)
    if status != expected:
        raise AssertionError(f"{method} {path}: esperado {expected}, recebido {status}: {result}")
    return result


def main():
    connection = pika.BlockingConnection(pika.ConnectionParameters(
        host=os.environ.get("RABBITMQ_HOST", "rabbitmq"),
        port=int(os.environ.get("RABBITMQ_AMQP_PORT", "5672")),
        credentials=pika.PlainCredentials(os.environ["RABBITMQ_USER"], os.environ["RABBITMQ_PASSWORD"]),
    ))
    channel = connection.channel()
    queue = channel.queue_declare(queue="", exclusive=True).method.queue
    channel.queue_bind(exchange="eventhub.events", queue=queue, routing_key="catalog.#")
    try:
        token = call("POST", "/auth/login", 200, {
            "email": os.environ.get("CATALOG_ORGANIZER_EMAIL", "organizer@eventhub.local"),
            "password": os.environ.get("CATALOG_ORGANIZER_PASSWORD", "eventhub-demo"),
        })["accessToken"]
        start = datetime.now(timezone.utc) + timedelta(days=30)
        end = start + timedelta(days=1)
        event = call("POST", "/api/v1/events", 201, {
            "title": f"Outbox teste {uuid.uuid4().hex}",
            "description": "Teste",
            "modality": "ONLINE", "online_url": "https://example.com",
            "starts_at": start.isoformat(), "ends_at": end.isoformat(),
        }, token)
        event_id = event["id"]
        call("PATCH", f"/api/v1/events/{event_id}", 200, {"summary": "alterado"}, token)
        activity = call("POST", f"/api/v1/events/{event_id}/activities", 201, {
            "title": "Atividade de teste",
            "starts_at": (start + timedelta(hours=1)).isoformat(),
            "ends_at": (start + timedelta(hours=2)).isoformat(),
            "capacity": 12,
        }, token)
        activity_id = activity["id"]
        call("PATCH", f"/api/v1/activities/{activity_id}", 200, {"title": "Atividade atualizada"}, token)
        call("POST", f"/api/v1/events/{event_id}/publish", 200, token=token)
        call("GET", f"/api/v1/events/{event_id}", 200, token=token)
        call("PATCH", f"/api/v1/activities/{activity_id}", 422, {"capacity": -1}, token)
        call("DELETE", f"/api/v1/activities/{activity_id}", 204, token=token)
        def create_published_activity(title):
            return call("POST", f"/api/v1/events/{event_id}/activities", 201, {
                "title": title,
                "starts_at": (start + timedelta(hours=3)).isoformat(),
                "ends_at": (start + timedelta(hours=4)).isoformat(),
            }, token)

        direct_cancel = create_published_activity("Cancelamento direto")
        cascade_cancel = create_published_activity("Cancelamento em cascata")
        call("POST", f"/api/v1/activities/{direct_cancel['id']}/cancel", 200, token=token)
        call("POST", f"/api/v1/events/{event_id}/cancel", 200, {"reason": "Teste concluído"}, token)
        expected = {
            ("event", event_id): ["created", "updated", "published", "cancelled"],
            ("activity", activity_id): ["created", "updated", "published", "deleted"],
            ("activity", direct_cancel["id"]): ["created", "published", "cancelled"],
            ("activity", cascade_cancel["id"]): ["created", "published", "cancelled"],
        }
        found = {key: [] for key in expected}
        seen_ids = set()
        deadline = time.monotonic() + 30
        last_received = time.monotonic()
        while time.monotonic() < deadline:
            method, properties, body = channel.basic_get(queue, auto_ack=True)
            if not method:
                if all(len(found[key]) >= len(expected[key]) for key in expected) and time.monotonic() - last_received > 2:
                    break
                time.sleep(0.1)
                continue
            last_received = time.monotonic()
            message = json.loads(body)
            entity = method.routing_key.split(".")[1]
            payload = message["payload"].get(entity, {})
            key = (entity, payload.get("id"))
            if key not in found:
                continue
            if message["eventId"] in seen_ids:
                continue
            seen_ids.add(message["eventId"])
            assert message["type"] == method.routing_key == properties.type
            assert message["eventId"] == properties.message_id
            assert message["version"] == 1 and message["occurredAt"]
            assert message["traceparent"] == TRACE
            if entity == "activity":
                assert payload["event_id"] == event_id
                assert message["payload"]["organizationId"] == event["organization_id"]
                assert message["payload"]["eventStatus"] in ("DRAFT", "PUBLISHED", "CANCELLED")
            found[key].append(message["type"].split(".")[-1])
        assert found == expected, f"eventos esperados {expected}, recebidos {found}"
        print("ok   eventos por entidade, ordem, envelope, trace e ausência de eventos de leitura/erro")
    finally:
        connection.close()


if __name__ == "__main__":
    main()
