#!/usr/bin/env python3
"""Teste de integração do catálogo pelo Traefik; cria um evento de teste no banco."""
import json
import os
import subprocess
import urllib.error
import urllib.request
import uuid
import time
from datetime import datetime, timedelta, timezone


def gateway_url():
    if "GATEWAY_URL" in os.environ:
        return os.environ["GATEWAY_URL"].rstrip("/")
    profile = os.environ.get("MINIKUBE_PROFILE", "eventhub")
    ip = subprocess.check_output(["minikube", "-p", profile, "ip"], text=True).strip()
    return f"http://{ip}:30080"


def request(base, method, path, body=None, token=None, extra_headers=None):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    headers.update(extra_headers or {})
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(base + path, data=data, method=method, headers=headers)
    try:
        response = urllib.request.urlopen(req, timeout=15)
    except urllib.error.HTTPError as error:
        response = error
    with response:
        raw = response.read()
        try:
            result = json.loads(raw) if raw else None
        except ValueError:
            result = raw.decode(errors="replace")
        return response.status, result


def check(response, expected, description):
    status, body = response
    if status != expected:
        raise AssertionError(f"{description}: esperado HTTP {expected}, recebido {status}: {body}")
    print(f"ok   {description} ({status})")
    return body


def projected(base, path, expected):
    deadline = time.monotonic() + 60
    while time.monotonic() < deadline:
        result = request(base, "GET", path)
        if result[0] == expected:
            return result
        time.sleep(0.25)
    raise AssertionError(f"Projeção não convergiu: {path}: {result}")


def check_validation_problem(base, token):
    req = urllib.request.Request(
        base + "/api/v1/events", data=b"{}", method="POST",
        headers={"Content-Type": "application/json", "Authorization": f"Bearer {token}"},
    )
    try:
        urllib.request.urlopen(req, timeout=15).close()
    except urllib.error.HTTPError as error:
        with error:
            body = json.load(error)
            if (error.code == 422 and error.headers.get_content_type() == "application/problem+json"
                    and body.get("status") == 422 and body.get("errors")):
                print("ok   erro de validação application/problem+json (422)")
                return
            raise AssertionError(f"erro de validação inesperado: {error.code}, {body}") from error
    raise AssertionError("requisição inválida foi aceita")


def main():
    base = gateway_url()
    print(f"gateway: {base}")
    check(request(base, "GET", "/health/catalog"), 200, "health do catálogo e banco")
    openapi = check(request(base, "GET", "/catalog/openapi.json"), 200, "OpenAPI")
    paths = openapi["paths"]
    assert paths["/api/v1/events"]["post"]["tags"] == ["Eventos — gestão"]
    assert paths["/api/v1/events/{event_id}/activities"]["post"]["tags"] == ["Atividades — gestão"]
    assert paths["/api/v1/public/events"]["get"]["tags"] == ["Eventos — consulta pública"]
    assert paths["/api/v1/public/activities/{activity_id}"]["get"]["tags"] == ["Atividades — consulta pública"]
    assert paths["/api/v1/events"]["post"]["security"] == [{"BearerAuth": []}]
    assert "security" not in paths["/api/v1/public/events"]["get"]
    print("ok   OpenAPI separado por entidade e autenticação")
    check(request(base, "GET", "/catalog/docs"), 200, "Swagger")
    check(request(base, "GET", "/api/v1/public/events"), 200, "consulta pública")
    check(request(base, "GET", "/api/v1/events"), 401, "gestão sem token")
    check(request(base, "GET", "/api/v1/events", extra_headers={
        "X-Org-Id": str(uuid.uuid4()), "X-User-Roles": "organizer",
        "X-Organization-Id": str(uuid.uuid4()),
    }), 401, "headers forjados sem token")
    check(request(base, "GET", "/api/v1/events", token="invalido"), 401, "token inválido")
    check(request(base, "POST", f"/internal/activities/{uuid.uuid4()}/seats/reserve", {}), 404,
          "rota interna indisponível pelo gateway")

    email = f"catalog-smoke-{uuid.uuid4().hex}@example.com"
    password = "senha-forte-123"
    check(request(base, "POST", "/auth/register", {
        "email": email, "name": "Teste Catalog", "password": password,
    }), 201, "cadastro de participante")
    participant = check(request(base, "POST", "/auth/login", {
        "email": email, "password": password,
    }), 200, "login de participante")["accessToken"]
    check(request(base, "GET", "/api/v1/events", token=participant, extra_headers={
        "X-Org-Id": str(uuid.uuid4()), "X-User-Roles": "organizer",
    }), 403, "participante não pode gerir eventos mesmo com headers forjados")

    organizer = check(request(base, "POST", "/auth/login", {
        "email": os.environ.get("CATALOG_ORGANIZER_EMAIL", "organizer@eventhub.local"),
        "password": os.environ.get("CATALOG_ORGANIZER_PASSWORD", "eventhub-demo"),
    }), 200, "login de organizador")["accessToken"]
    check_validation_problem(base, organizer)
    identity = check(request(base, "GET", "/auth/me", token=organizer), 200, "identidade do organizador")
    now = datetime.now(timezone.utc)
    starts = now + timedelta(days=30)
    ends = starts + timedelta(days=1)
    event = check(request(base, "POST", "/api/v1/events", {
        "title": f"Catalog smoke {uuid.uuid4().hex}",
        "description": "Evento de teste",
        "modality": "ONLINE",
        "online_url": "https://example.com/event",
        "starts_at": starts.isoformat(),
        "ends_at": ends.isoformat(),
    }, token=organizer, extra_headers={"X-Org-Id": str(uuid.uuid4())}), 201,
        "criação de evento com organização verificada")
    if event["organization_id"] != identity["orgId"]:
        raise AssertionError("o catálogo aceitou uma organização diferente da identidade verificada")
    event_id = event["id"]
    check(request(base, "GET", f"/api/v1/public/events/{event_id}"), 404, "rascunho não é público")
    activity = check(request(base, "POST", f"/api/v1/events/{event_id}/activities", {
        "title": "Atividade de teste",
        "starts_at": (starts + timedelta(hours=1)).isoformat(),
        "ends_at": (starts + timedelta(hours=2)).isoformat(),
        "capacity": 10,
    }, token=organizer), 201, "criação de atividade")
    check(request(base, "POST", f"/api/v1/events/{event_id}/publish", token=organizer),
          200, "publicação do evento")
    check(projected(base, f"/api/v1/public/events/{event_id}", 200), 200, "evento público")
    # A programação também vem do modelo de leitura (CQRS): espera a atividade ser projetada.
    deadline = time.monotonic() + 60
    while True:
        schedule = check(request(base, "GET", f"/api/v1/public/events/{event_id}/activities"),
                         200, "programação pública")
        if any(item["id"] == activity["id"] for item in schedule):
            break
        if time.monotonic() > deadline:
            raise AssertionError("atividade criada não aparece na programação")
        time.sleep(0.25)
    check(request(base, "POST", f"/api/v1/events/{event_id}/cancel",
                  {"reason": "Fim do teste de integração"}, token=organizer),
          200, "cancelamento do evento de teste")
    check(projected(base, f"/api/v1/public/events/{event_id}", 404), 404, "evento cancelado não é público")


if __name__ == "__main__":
    main()
