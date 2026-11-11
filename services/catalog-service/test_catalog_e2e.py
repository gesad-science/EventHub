#!/usr/bin/env python3
"""
Testes end-to-end (caixa-preta) do microserviço de Catálogo do EventHub.

- Só usa a biblioteca padrão do Python (3.9+): nenhuma dependência para instalar.
- Assume que o serviço JÁ ESTÁ rodando.
- Acessa o serviço diretamente, sem autenticação; habilite ENABLE_LEGACY_SEATS_API
  apenas no ambiente isolado de teste para exercitar as rotas legadas de vagas.
- Cada execução usa um identificador único (organização, títulos, cidade), então
  pode ser repetida sem colidir com dados anteriores.
  (A API não tem DELETE de evento: os dados de teste ficam no banco.)

Uso:
    python test_catalog_e2e.py
    python test_catalog_e2e.py --base-url http://localhost:8000
    EVENTHUB_URL=http://catalogo:8000 python test_catalog_e2e.py
    python test_catalog_e2e.py -k seats        # roda só testes cujo nome contém "seats"
    python test_catalog_e2e.py -v              # mostra detalhes das falhas

Código de saída: 0 se tudo passou, 1 se algum teste falhou.
"""
import argparse
import json
import os
import sys
import time
import traceback
import urllib.error
import urllib.request
import uuid
from collections import namedtuple
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

Resp = namedtuple("Resp", "status body")

BASE_URL = os.environ.get("EVENTHUB_URL", "http://localhost:8000")
RUN = uuid.uuid4().hex[:8]                 # marca única desta execução
ORG = str(uuid.uuid4())                    # organização "dona" dos eventos
OTHER_ORG = str(uuid.uuid4())              # outra organização (teste de isolamento)
CITY = f"Cidade{RUN}"
TOKEN = f"zq{RUN}"                         # palavra única para testar busca textual
ctx = {}                                   # estado compartilhado entre os testes
TESTS = []


# ----------------------------------------------------------------- infraestrutura
def api(method, path, body=None, org=ORG, headers=None):
    h = {"Content-Type": "application/json"}
    if org:
        h["X-Org-Id"] = org
    h.update(headers or {})
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE_URL + path, data=data, method=method, headers=h)
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            raw = r.read()
            return Resp(r.status, json.loads(raw) if raw else None)
    except urllib.error.HTTPError as e:
        raw = e.read()
        try:
            return Resp(e.code, json.loads(raw) if raw else None)
        except ValueError:
            return Resp(e.code, raw.decode(errors="replace"))


def public(path):
    return api("GET", path, org=None)


def test(fn):
    TESTS.append(fn)
    return fn


def expect(cond, msg):
    if not cond:
        raise AssertionError(msg)


def expect_status(resp, code, what=""):
    expect(resp.status == code, f"{what} esperado HTTP {code}, recebido {resp.status}: {resp.body}")


def iso(dt):
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


# datas: evento daqui a 30 dias, 3 dias de duração
D1 = (datetime.now(timezone.utc) + timedelta(days=30)).replace(hour=0, minute=0, second=0, microsecond=0)
D2, D3 = D1 + timedelta(days=1), D1 + timedelta(days=2)
EV_START, EV_END = D1 + timedelta(hours=8), D3 + timedelta(hours=18)


def event_payload(**over):
    p = {
        "title": f"Congresso {TOKEN}",
        "summary": "Congresso de teste automatizado",
        "description": "Descrição completa do congresso de teste.",
        "modality": "PRESENCIAL",
        "venue": "Centro de Eventos",
        "city": CITY,
        "starts_at": iso(EV_START),
        "ends_at": iso(EV_END),
    }
    p.update(over)
    return p


def activity_payload(**over):
    p = {
        "title": "Palestra de abertura",
        "type": "PALESTRA",
        "starts_at": iso(D1 + timedelta(hours=9)),
        "ends_at": iso(D1 + timedelta(hours=10)),
        "location": "Auditório Principal",
        "capacity": 5,
        "price": "0",
        "responsibles": [{"name": "Ana Souza", "email": "ana@example.com",
                          "role": "Palestrante", "institution": "UFC"}],
    }
    p.update(over)
    return p


def eid():
    return ctx["event"]["id"]


# --------------------------------------------------------------------- infra / RF02
@test
def health_check():
    r = public("/health")
    expect_status(r, 200)
    expect(r.body.get("status") == "ok", f"corpo inesperado: {r.body}")


@test
def event_requires_organization_header():
    r = api("POST", "/api/v1/events", event_payload(), org=None)
    expect_status(r, 403, "sem X-Org-Id")


@test
def event_rejects_invalid_period():
    r = api("POST", "/api/v1/events", event_payload(starts_at=iso(EV_END), ends_at=iso(EV_START)))
    expect_status(r, 422, "período invertido")


@test
def event_rejects_naive_datetime():
    r = api("POST", "/api/v1/events", event_payload(starts_at="2030-01-01T08:00:00"))
    expect_status(r, 422, "datetime sem fuso")


@test
def event_rejects_short_title_and_bad_email():
    expect_status(api("POST", "/api/v1/events", event_payload(title="ab")), 422, "título curto")
    expect_status(api("POST", "/api/v1/events", event_payload(contact_email="nao-e-email")), 422, "e-mail inválido")


@test
def event_create_ok_starts_as_draft():
    r = api("POST", "/api/v1/events", event_payload())
    expect_status(r, 201)
    ev = r.body
    expect(ev["status"] == "DRAFT", f"status inicial deveria ser DRAFT: {ev['status']}")
    expect(ev["organization_id"] == ORG, "organization_id deve vir do header")
    expect(ev["slug"] and ev["id"], "id/slug ausentes")
    ctx["event"] = ev


@test
def event_is_isolated_per_organization():
    expect_status(api("GET", f"/api/v1/events/{eid()}", org=OTHER_ORG), 404, "GET de outra org")
    expect_status(api("PATCH", f"/api/v1/events/{eid()}", {"summary": "x"}, org=OTHER_ORG), 404, "PATCH de outra org")
    expect_status(api("POST", f"/api/v1/events/{eid()}/publish", org=OTHER_ORG), 404, "publish de outra org")
    mine = api("GET", "/api/v1/events")
    expect_status(mine, 200)
    expect(any(e["id"] == eid() for e in mine.body), "evento não listado para o dono")
    theirs = api("GET", "/api/v1/events", org=OTHER_ORG)
    expect(all(e["id"] != eid() for e in theirs.body), "evento vazou para outra organização")


@test
def draft_event_is_not_public():
    expect_status(public(f"/api/v1/public/events/{eid()}"), 404, "detalhe público de DRAFT")
    r = public(f"/api/v1/public/events?q={TOKEN}")
    expect_status(r, 200)
    expect(r.body["total"] == 0, f"DRAFT apareceu na busca pública: {r.body['total']}")


@test
def event_update_ok():
    r = api("PATCH", f"/api/v1/events/{eid()}", {"summary": "Resumo atualizado"})
    expect_status(r, 200)
    expect(r.body["summary"] == "Resumo atualizado", "summary não foi atualizado")
    expect(r.body["title"] == f"Congresso {TOKEN}", "PATCH não pode alterar campos omitidos")
    expect_status(api("PATCH", f"/api/v1/events/{eid()}", {"title": None}), 422, "título nulo")
    expect_status(api("PATCH", f"/api/v1/events/{eid()}",
                      {"starts_at": iso(EV_END), "ends_at": iso(EV_START)}), 422, "período inválido no PATCH")


@test
def publish_requires_minimum_data():
    # sem descrição
    r = api("POST", "/api/v1/events", event_payload(title=f"Sem descricao {RUN}", description=None))
    expect_status(r, 201)
    expect_status(api("POST", f"/api/v1/events/{r.body['id']}/publish"), 422, "publicar sem descrição")
    # online sem URL
    r = api("POST", "/api/v1/events", event_payload(title=f"Online sem url {RUN}", modality="ONLINE", venue=None))
    expect_status(r, 201)
    expect_status(api("POST", f"/api/v1/events/{r.body['id']}/publish"), 422, "publicar ONLINE sem online_url")
    # presencial sem local
    r = api("POST", "/api/v1/events", event_payload(title=f"Sem local {RUN}", venue=None))
    expect_status(r, 201)
    expect_status(api("POST", f"/api/v1/events/{r.body['id']}/publish"), 422, "publicar PRESENCIAL sem venue")


# ------------------------------------------------------------------------- RF03
@test
def activity_must_be_inside_event_period():
    r = api("POST", f"/api/v1/events/{eid()}/activities",
            activity_payload(starts_at=iso(D1 - timedelta(days=2)), ends_at=iso(D1 - timedelta(days=2) + timedelta(hours=1))))
    expect_status(r, 422, "atividade antes do evento")
    r = api("POST", f"/api/v1/events/{eid()}/activities",
            activity_payload(starts_at=iso(D3 + timedelta(hours=20)), ends_at=iso(D3 + timedelta(hours=21))))
    expect_status(r, 422, "atividade depois do evento")


@test
def activity_rejects_invalid_rules():
    base = f"/api/v1/events/{eid()}/activities"
    expect_status(api("POST", base, activity_payload(ends_at=iso(D1 + timedelta(hours=8)))), 422, "fim antes do início")
    expect_status(api("POST", base, activity_payload(capacity=0)), 422, "capacidade 0")
    expect_status(api("POST", base, activity_payload(price="-1")), 422, "preço negativo")
    expect_status(api("POST", base, activity_payload(
        registration_opens_at=iso(D1), registration_closes_at=iso(D1 - timedelta(days=1)))), 422, "janela invertida")
    expect_status(api("POST", base, activity_payload(
        registration_closes_at=iso(D1 + timedelta(hours=11)))), 422, "inscrição fecha após o fim da atividade")


@test
def activity_create_ok():
    base = f"/api/v1/events/{eid()}/activities"
    a = api("POST", base, activity_payload())
    expect_status(a, 201, "atividade A")
    expect(a.body["status"] == "SCHEDULED", "status inicial da atividade")
    expect(a.body["seats_available"] == 5 and a.body["seats_taken"] == 0, f"vagas: {a.body}")
    expect(len(a.body["responsibles"]) == 1 and a.body["responsibles"][0]["name"] == "Ana Souza", "responsáveis")
    expect(a.body["registration_status"] == "OPEN", f"registration_status: {a.body['registration_status']}")

    b = api("POST", base, activity_payload(
        title="Workshop de Python", type="WORKSHOP", location="Laboratório 2", capacity=None, price="50.00",
        starts_at=iso(D2 + timedelta(hours=14)), ends_at=iso(D2 + timedelta(hours=17))))
    expect_status(b, 201, "atividade B")
    expect(b.body["seats_available"] is None, "capacidade nula = ilimitado")

    c = api("POST", base, activity_payload(
        title="Minicurso lotado", type="MINICURSO", location="Sala 10", capacity=1,
        starts_at=iso(D1 + timedelta(hours=11)), ends_at=iso(D1 + timedelta(hours=12))))
    expect_status(c, 201, "atividade C")
    ctx.update(act_a=a.body, act_b=b.body, act_c=c.body)


@test
def activity_update_ok_and_replaces_responsibles():
    a = ctx["act_a"]
    r = api("PATCH", f"/api/v1/activities/{a['id']}", {
        "description": "Nova descrição",
        "responsibles": [{"name": "Bruno Lima"}, {"name": "Carla Dias", "role": "Mediadora"}]})
    expect_status(r, 200)
    names = sorted(x["name"] for x in r.body["responsibles"])
    expect(names == ["Bruno Lima", "Carla Dias"], f"responsáveis deveriam ser substituídos: {names}")
    expect(r.body["title"] == a["title"], "PATCH alterou campo omitido")


@test
def activity_isolated_per_organization():
    a = ctx["act_a"]
    expect_status(api("GET", f"/api/v1/activities/{a['id']}", org=OTHER_ORG), 404, "GET de outra org")
    expect_status(api("PATCH", f"/api/v1/activities/{a['id']}", {"title": "hack"}, org=OTHER_ORG), 404, "PATCH de outra org")
    expect_status(api("POST", f"/api/v1/events/{eid()}/activities", activity_payload(), org=OTHER_ORG), 404, "criar em evento alheio")


@test
def event_period_cannot_exclude_existing_activities():
    r = api("PATCH", f"/api/v1/events/{eid()}", {"ends_at": iso(D2)})  # workshop B é no dia 2 à tarde
    expect_status(r, 422, "encolher período deixando atividade de fora")


@test
def publish_event_ok_and_not_twice():
    r = api("POST", f"/api/v1/events/{eid()}/publish")
    expect_status(r, 200)
    expect(r.body["status"] == "PUBLISHED" and r.body["published_at"], "evento não ficou publicado")
    expect_status(api("POST", f"/api/v1/events/{eid()}/publish"), 409, "publicar duas vezes")


# ------------------------------------------------------------------------- RF04
@test
def public_search_filters():
    r = public(f"/api/v1/public/events?q={TOKEN}")
    expect_status(r, 200)
    expect(r.body["total"] == 1 and r.body["items"][0]["id"] == eid(), f"busca por texto: {r.body['total']}")
    expect(public(f"/api/v1/public/events?city={CITY}").body["total"] == 1, "filtro por cidade")
    expect(public(f"/api/v1/public/events?city={CITY}&modality=PRESENCIAL").body["total"] == 1, "modalidade PRESENCIAL")
    expect(public(f"/api/v1/public/events?city={CITY}&modality=ONLINE").body["total"] == 0, "modalidade ONLINE")
    expect(public(f"/api/v1/public/events?organization_id={ORG}").body["total"] == 1, "filtro por organização")
    expect(public(f"/api/v1/public/events?q={TOKEN}x").body["total"] == 0, "busca sem resultado")
    d = D1.strftime("%Y-%m-%d")
    expect(public(f"/api/v1/public/events?city={CITY}&starts_from={d}&starts_until={d}").body["total"] == 1, "intervalo de datas")
    far = (D1 + timedelta(days=200)).strftime("%Y-%m-%d")
    expect(public(f"/api/v1/public/events?city={CITY}&starts_from={far}").body["total"] == 0, "intervalo fora do evento")


@test
def public_search_pagination():
    # cria + publica um segundo evento na mesma cidade para paginar
    r = api("POST", "/api/v1/events", event_payload(title=f"Seminario {RUN}"))
    expect_status(r, 201)
    expect_status(api("POST", f"/api/v1/events/{r.body['id']}/publish"), 200)
    ctx["event2"] = r.body
    p1 = public(f"/api/v1/public/events?city={CITY}&size=1&page=1").body
    p2 = public(f"/api/v1/public/events?city={CITY}&size=1&page=2").body
    expect(p1["total"] == 2 and p2["total"] == 2, f"total: {p1['total']}/{p2['total']}")
    expect(len(p1["items"]) == 1 and len(p2["items"]) == 1, "tamanho da página")
    expect(p1["items"][0]["id"] != p2["items"][0]["id"], "páginas repetiram o mesmo item")
    expect_status(public("/api/v1/public/events?size=1000"), 422, "size acima do limite")
    expect_status(public("/api/v1/public/events?page=0"), 422, "page=0")


@test
def public_event_detail_by_id_and_slug():
    by_id = public(f"/api/v1/public/events/{eid()}")
    by_slug = public(f"/api/v1/public/events/{ctx['event']['slug']}")
    expect_status(by_id, 200)
    expect_status(by_slug, 200)
    expect(by_id.body["id"] == by_slug.body["id"] == eid(), "id e slug devem resolver o mesmo evento")
    expect("status" not in by_id.body and "cancellation_reason" not in by_id.body, "visão pública vazou campos internos")
    expect_status(public(f"/api/v1/public/events/{uuid.uuid4()}"), 404, "evento inexistente")
    expect_status(public("/api/v1/public/events/slug-que-nao-existe"), 404, "slug inexistente")


@test
def public_schedule_lists_activities_sorted():
    r = public(f"/api/v1/public/events/{eid()}/activities")
    expect_status(r, 200)
    starts = [a["starts_at"] for a in r.body]
    expect(len(r.body) == 3, f"esperadas 3 atividades, vieram {len(r.body)}")
    expect(starts == sorted(starts), "programação deve vir ordenada por horário")
    expect(all("seats_available" in a and "registration_status" in a for a in r.body), "faltam campos de vagas")


@test
def public_schedule_filters():
    base = f"/api/v1/public/events/{eid()}/activities"
    expect(len(public(base + "?type=WORKSHOP").body) == 1, "filtro por tipo")
    expect(len(public(base + f"?day={D1.date()}").body) == 2, "filtro por dia 1")
    expect(len(public(base + f"?day={D2.date()}").body) == 1, "filtro por dia 2")
    expect(len(public(base + f"?day={D3.date()}").body) == 0, "filtro por dia 3")
    expect(len(public(base + "?location=laborat").body) == 1, "filtro por local (parcial, case-insensitive)")
    expect(len(public(base + "?only_available=true").body) == 3, "todas têm vaga inicialmente")


@test
def public_activity_detail():
    r = public(f"/api/v1/public/activities/{ctx['act_b']['id']}")
    expect_status(r, 200)
    expect(r.body["title"] == "Workshop de Python" and float(r.body["price"]) == 50.0, f"detalhe: {r.body}")
    expect_status(public(f"/api/v1/public/activities/{uuid.uuid4()}"), 404, "atividade inexistente")


# ------------------------------------------------------------------ controle de vagas
@test
def seats_reserve_until_sold_out():
    c = ctx["act_c"]["id"]
    r = api("POST", f"/internal/activities/{c}/seats/reserve", {}, org=None)
    expect_status(r, 200, "primeira reserva")
    expect(r.body["seats_taken"] == 1 and r.body["seats_available"] == 0, f"{r.body}")
    expect_status(api("POST", f"/internal/activities/{c}/seats/reserve", {}, org=None), 409, "reserva acima da capacidade")
    expect_status(api("POST", f"/internal/activities/{uuid.uuid4()}/seats/reserve", {}, org=None), 404, "atividade inexistente")
    expect_status(api("POST", f"/internal/activities/{c}/seats/reserve", {"quantity": 0}, org=None), 422, "quantidade 0")

    d = public(f"/api/v1/public/activities/{c}").body
    expect(d["registration_status"] == "SOLD_OUT" and d["seats_available"] == 0, f"deveria estar esgotada: {d}")
    avail = public(f"/api/v1/public/events/{eid()}/activities?only_available=true").body
    expect(all(a["id"] != c for a in avail), "atividade esgotada apareceu em only_available")


@test
def seats_release():
    c = ctx["act_c"]["id"]
    expect_status(api("POST", f"/internal/activities/{c}/seats/release", {"quantity": 5}, org=None), 409, "liberar mais do que ocupado")
    r = api("POST", f"/internal/activities/{c}/seats/release", {}, org=None)
    expect_status(r, 200)
    expect(r.body["seats_taken"] == 0 and r.body["seats_available"] == 1, f"{r.body}")
    expect(public(f"/api/v1/public/activities/{c}").body["registration_status"] == "OPEN", "deveria reabrir")


@test
def seats_unlimited_activity_never_sells_out():
    b = ctx["act_b"]["id"]
    r = api("POST", f"/internal/activities/{b}/seats/reserve", {"quantity": 500}, org=None)
    expect_status(r, 200)
    expect(r.body["seats_available"] is None, "atividade ilimitada não deve ter seats_available")
    api("POST", f"/internal/activities/{b}/seats/release", {"quantity": 500}, org=None)


@test
def seats_no_overbooking_under_concurrency():
    a = ctx["act_a"]["id"]          # capacidade 5
    def reserve(_):
        return api("POST", f"/internal/activities/{a}/seats/reserve", {}, org=None).status
    with ThreadPoolExecutor(max_workers=20) as ex:
        codes = list(ex.map(reserve, range(20)))
    ok, conflict = codes.count(200), codes.count(409)
    final = public(f"/api/v1/public/activities/{a}").body
    expect(ok == 5, f"deveriam ser aceitas exatamente 5 reservas, foram {ok} (códigos: {sorted(set(codes))})")
    expect(conflict == 15, f"as outras 15 deveriam ser 409, foram {conflict}")
    expect(final["seats_taken"] == 5 and final["seats_available"] == 0, f"estado final: {final}")
    api("POST", f"/internal/activities/{a}/seats/release", {"quantity": 5}, org=None)  # limpa


@test
def capacity_cannot_drop_below_seats_taken():
    c = ctx["act_c"]["id"]
    ctx2 = api("POST", f"/api/v1/events/{eid()}/activities", activity_payload(
        title="Sessão técnica", type="SESSAO_TECNICA", capacity=10,
        starts_at=iso(D3 + timedelta(hours=9)), ends_at=iso(D3 + timedelta(hours=10))))
    expect_status(ctx2, 201)
    d = ctx2.body
    ctx["act_d"] = d
    api("POST", f"/internal/activities/{d['id']}/seats/reserve", {"quantity": 6}, org=None)
    expect_status(api("PATCH", f"/api/v1/activities/{d['id']}", {"capacity": 3}), 422, "capacity < seats_taken")
    expect_status(api("PATCH", f"/api/v1/activities/{d['id']}", {"capacity": 8}), 200, "capacity >= seats_taken")


@test
def activity_with_attendees_cannot_be_deleted_but_empty_can():
    d = ctx["act_d"]["id"]
    expect_status(api("DELETE", f"/api/v1/activities/{d}"), 409, "apagar com inscritos")
    api("POST", f"/internal/activities/{d}/seats/release", {"quantity": 6}, org=None)
    expect_status(api("DELETE", f"/api/v1/activities/{d}"), 204, "apagar sem inscritos")
    expect_status(api("GET", f"/api/v1/activities/{d}"), 404, "atividade apagada")


# ------------------------------------------------------------------- cancelamentos
@test
def cancel_activity():
    c = ctx["act_c"]["id"]
    r = api("POST", f"/api/v1/activities/{c}/cancel")
    expect_status(r, 200)
    expect(r.body["status"] == "CANCELLED" and r.body["registration_status"] == "CANCELLED", f"{r.body}")
    expect_status(api("POST", f"/api/v1/activities/{c}/cancel"), 409, "cancelar duas vezes")
    expect_status(api("PATCH", f"/api/v1/activities/{c}", {"title": "novo título"}), 409, "editar cancelada")
    expect_status(api("POST", f"/internal/activities/{c}/seats/reserve", {}, org=None), 409, "reservar em cancelada")
    sched = public(f"/api/v1/public/events/{eid()}/activities").body
    expect(any(a["id"] == c and a["status"] == "CANCELLED" for a in sched), "cancelada deve continuar visível na programação")
    sched = public(f"/api/v1/public/events/{eid()}/activities?include_cancelled=false").body
    expect(all(a["id"] != c for a in sched), "include_cancelled=false deveria ocultá-la")


@test
def cancel_event_cascades_to_activities():
    r = api("POST", f"/api/v1/events/{eid()}/cancel", {})
    expect_status(r, 422, "cancelar sem motivo")
    r = api("POST", f"/api/v1/events/{eid()}/cancel", {"reason": "Força maior (teste)"})
    expect_status(r, 200)
    expect(r.body["status"] == "CANCELLED" and r.body["cancellation_reason"] and r.body["cancelled_at"], f"{r.body}")
    acts = api("GET", f"/api/v1/events/{eid()}/activities").body
    expect(acts and all(a["status"] == "CANCELLED" for a in acts), "atividades deveriam ser canceladas em cascata")


@test
def cancelled_event_is_locked_and_hidden():
    expect_status(api("POST", f"/api/v1/events/{eid()}/cancel", {"reason": "de novo"}), 409, "cancelar duas vezes")
    expect_status(api("PATCH", f"/api/v1/events/{eid()}", {"summary": "x"}), 409, "editar cancelado")
    expect_status(api("POST", f"/api/v1/events/{eid()}/publish"), 409, "publicar cancelado")
    expect_status(api("POST", f"/api/v1/events/{eid()}/activities", activity_payload()), 409, "criar atividade em cancelado")
    expect_status(public(f"/api/v1/public/events/{eid()}"), 404, "detalhe público de cancelado")
    expect(public(f"/api/v1/public/events?q={TOKEN}").body["total"] == 0, "cancelado apareceu na busca")
    expect(public(f"/api/v1/public/events?city={CITY}").body["total"] == 1, "apenas o 2º evento deveria restar")


# ------------------------------------------------------------------------ runner
def main():
    global BASE_URL
    ap = argparse.ArgumentParser(description="Testes E2E do Catálogo EventHub")
    ap.add_argument("--base-url", default=BASE_URL)
    ap.add_argument("-k", dest="keyword", help="roda apenas testes cujo nome contém este texto")
    ap.add_argument("-v", "--verbose", action="store_true", help="mostra traceback das falhas")
    args = ap.parse_args()
    BASE_URL = args.base_url.rstrip("/")

    try:
        api("GET", "/health", org=None)
    except Exception as e:  # noqa: BLE001
        print(f"Não consegui conectar em {BASE_URL}: {e}\nO serviço está rodando? (docker compose up)")
        return 2

    print(f"Catálogo EventHub — testes E2E\nURL: {BASE_URL}   run: {RUN}\n")
    selected = [t for t in TESTS if not args.keyword or args.keyword in t.__name__]
    passed = failed = 0
    t0 = time.time()
    for fn in selected:
        try:
            fn()
            passed += 1
            print(f"  \033[32mPASS\033[0m  {fn.__name__}")
        except AssertionError as e:
            failed += 1
            print(f"  \033[31mFAIL\033[0m  {fn.__name__}\n        {e}")
        except Exception as e:  # noqa: BLE001
            failed += 1
            print(f"  \033[31mERRO\033[0m  {fn.__name__}\n        {type(e).__name__}: {e}")
            if args.verbose:
                traceback.print_exc()
    print(f"\n{passed} passaram, {failed} falharam, {len(selected)} no total ({time.time() - t0:.1f}s)")
    if args.keyword:
        print("Obs.: com -k, testes que dependem de estado criado por outros podem falhar.")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
