#!/usr/bin/env bash
# Teste ponta a ponta do serviço de certificados pelo gateway:
#   Identity (contas/JWT) → Catalog (evento real) → RabbitMQ → Certificates → certificate.issued.
# Teste isolado: o check-in é simulado publicando attendance.checked_in no
# exchange eventhub.events. Para presença real via Checkin Go, use make smoke-checkin.
# Cria contas, um evento de teste (cancelado no fim) e um certificado, que permanecem no banco.
#
# Uso: make smoke-certificates   (ou GATEWAY_URL=http://localhost:8080 ./test_certificates.sh)
set -euo pipefail

NS="${NAMESPACE:-eventhub}"
GW="${GATEWAY_URL:-http://$(minikube -p "${MINIKUBE_PROFILE:-eventhub}" ip):30080}"
GW="${GW%/}"
ORGANIZER_EMAIL="${CERTIFICATES_ORGANIZER_EMAIL:-organizer@eventhub.local}"
ORGANIZER_PASSWORD="${CERTIFICATES_ORGANIZER_PASSWORD:-eventhub-demo}"
ACTIVITY_SECONDS="${ACTIVITY_SECONDS:-3600}"   # a atividade permanece em andamento durante a emissão
PASSWORD="senha-forte-123"
RUN="$(date +%s)-$RANDOM"
fail=0
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

# ---------- helpers ----------
# http MÉTODO CAMINHO [TOKEN] [JSON] [HEADER extra...] → $STATUS, corpo em $tmp/body, headers em $tmp/headers
http() {
  local method=$1 path=$2 token=${3:-} data=${4:-}
  local args=(-s -o "$tmp/body" -D "$tmp/headers" -w '%{http_code}' -X "$method" "$GW$path")
  [[ -n "$token" ]] && args+=(-H "authorization: Bearer $token")
  [[ -n "$data" ]] && args+=(-H 'content-type: application/json' --data "$data")
  for extra in "${@:5}"; do args+=(-H "$extra"); done
  STATUS="$(curl "${args[@]}")"
}
ok()   { echo "ok   $1"; }
bad()  { echo "FAIL $1"; fail=1; }
check() { # descrição, status esperado
  if [[ "$STATUS" == "$2" ]]; then ok "$1 ($STATUS)"
  else bad "$1: esperado $2, veio $STATUS: $(head -c 400 "$tmp/body")"; fi
}
require() { check "$@"; [[ "$STATUS" == "$2" ]] || { echo "abortando: passo obrigatório falhou"; exit 1; }; }
# field caminho.do.campo → valor do JSON em $tmp/body (bool/listas em JSON)
field() {
  python3 - "$tmp/body" "$1" <<'PY'
import json, sys
value = json.load(open(sys.argv[1]))
for key in filter(None, sys.argv[2].split(".")):
    value = value[int(key)] if isinstance(value, list) else value[key]
print(json.dumps(value) if isinstance(value, (bool, list, dict)) or value is None else value)
PY
}
body_has() { grep -q -- "$1" "$tmp/body"; }
iso_in() { python3 -c 'import sys, datetime as d; print((d.datetime.now(d.timezone.utc) + d.timedelta(seconds=int(sys.argv[1]))).isoformat())' "$1"; }
login() { # email senha → $TOKEN
  http POST /auth/login "" "{\"email\":\"$1\",\"password\":\"$2\"}"
  require "login de $1" 200
  TOKEN="$(field accessToken)"
}
in_pod() { kubectl -n "$NS" exec -i deploy/certificates -- python - "$@"; }

echo "gateway: $GW"

# ---------- infraestrutura e documentação ----------
http GET /health/certificates;          require "health do serviço e do banco" 200
http GET /certificates/openapi.json;    check "OpenAPI público" 200
http GET /certificates/docs;            check "Swagger" 200

# ---------- autenticação no gateway ----------
http GET /api/v1/certificates/me;       check "listagem sem token" 401
http GET /api/v1/certificates/me "" "" "X-User-Id: 00000000-0000-4000-8000-000000000000" "X-User-Roles: staff"
check "headers de identidade forjados sem token" 401
http POST /api/v1/certificates "" '{}'; check "emissão sem token" 401

# ---------- contas ----------
register_participant() { # sufixo → $P_TOKEN $P_ID $P_NAME
  local email="cert-$1-$RUN@example.com"
  P_NAME="Participante ${1^} $RUN"
  http POST /auth/register "" "{\"email\":\"$email\",\"name\":\"$P_NAME\",\"password\":\"$PASSWORD\"}"
  require "cadastro do participante $1" 201
  login "$email" "$PASSWORD"; P_TOKEN="$TOKEN"
  http GET /auth/me "$P_TOKEN"; require "identidade do participante $1" 200
  P_ID="$(field id)"
}
register_participant ana;   alice_token="$P_TOKEN"; alice_id="$P_ID"; alice_name="$P_NAME"
register_participant bruno; bruno_token="$P_TOKEN"; bruno_id="$P_ID"

login "$ORGANIZER_EMAIL" "$ORGANIZER_PASSWORD"; org_token="$TOKEN"
other_email="cert-org-$RUN@example.com"
http POST /auth/register/organizer "" "{\"email\":\"$other_email\",\"name\":\"Outra Org\",\"password\":\"$PASSWORD\",\"organizationName\":\"Org certificados $RUN\"}"
require "cadastro de organizador de outra organização" 201
login "$other_email" "$PASSWORD"; other_org_token="$TOKEN"

# ---------- evento real no Catalog (termina em ACTIVITY_SECONDS) ----------
http POST /api/v1/events "$org_token" "{\"title\":\"Certificados smoke $RUN\",\"description\":\"Evento de teste de certificados\",\"modality\":\"ONLINE\",\"online_url\":\"https://example.com/cert\",\"starts_at\":\"$(iso_in -3600)\",\"ends_at\":\"$(iso_in $((ACTIVITY_SECONDS + 5)))\"}"
require "criação do evento no catálogo" 201
event_id="$(field id)"
http POST "/api/v1/events/$event_id/activities" "$org_token" "{\"title\":\"Oficina de certificados $RUN\",\"starts_at\":\"$(iso_in -1800)\",\"ends_at\":\"$(iso_in "$ACTIVITY_SECONDS")\"}"
require "criação da atividade" 201
activity_id="$(field id)"
http POST "/api/v1/events/$event_id/publish" "$org_token"; require "publicação do evento" 200

issue_body() { echo "{\"participantId\":\"$1\",\"targetId\":\"$activity_id\"}"; }

# ---------- sincronização Catalog → RabbitMQ → Certificates ----------
for _ in $(seq 1 30); do
  http POST /api/v1/certificates "$org_token" "$(issue_body "$alice_id" "$alice_name")"
  [[ "$STATUS" == 503 ]] || break
  sleep 1
done
check "atividade sincronizada pelo broker; emissão sem presença é recusada" 409
body_has "presença" && ok "motivo RN06: sem presença" || bad "motivo 'presença' ausente"

http POST /api/v1/certificates "$alice_token" "$(issue_body "$alice_id" "$alice_name")"
check "participante não emite certificado (gateway exige organizer/staff)" 403

# ---------- check-in simulado (contrato attendance.checked_in) ----------
in_pod "$alice_id" "$activity_id" "$event_id" <<'PY'
import json, sys, uuid
from datetime import datetime, timezone
import pika
from app.config import settings
participant, activity, event = sys.argv[1:4]
connection = pika.BlockingConnection(pika.ConnectionParameters(
    host=settings.rabbitmq_host, port=settings.rabbitmq_amqp_port,
    credentials=pika.PlainCredentials(settings.rabbitmq_user, settings.rabbitmq_password)))
channel = connection.channel()
channel.confirm_delivery()
now = datetime.now(timezone.utc).isoformat()
registration = str(uuid.uuid4())
# Mesmo formato que o Registration publica (Checkin exige kind).
channel.basic_publish("eventhub.events", "registration.confirmed", json.dumps({
    "eventId": str(uuid.uuid4()), "type": "registration.confirmed", "version": 1, "occurredAt": now,
    "traceparent": None,
    "payload": {"id": registration, "registrationId": registration, "participantId": participant,
                "eventId": event, "activityId": activity, "kind": "activity", "status": "confirmed"},
}).encode(), pika.BasicProperties(content_type="application/json", delivery_mode=2))
channel.basic_publish("eventhub.events", "attendance.checked_in", json.dumps({
    "eventId": str(uuid.uuid4()), "type": "attendance.checked_in", "version": 1, "occurredAt": now,
    "traceparent": None,
    "payload": {"participantId": participant, "targetId": activity, "eventId": event, "checkedInAt": now},
}).encode(), pika.BasicProperties(content_type="application/json", delivery_mode=2))
connection.close()
PY
ok "check-in da participante publicado em attendance.checked_in"

# ---------- RN06 durante a atividade ----------
http POST /api/v1/certificates "$org_token" "$(issue_body "$bruno_id" "Bruno")"
check "participante sem presença continua inelegível" 409

# ---------- emissão ----------
for _ in $(seq 1 15); do  # o check-in pode ainda estar a caminho
  http POST /api/v1/certificates "$org_token" "$(issue_body "$alice_id" "$alice_name")"
  [[ "$STATUS" == 409 ]] || break
  sleep 1
done
require "emissão do certificado antes do término" 201
cert_id="$(field id)"; code="$(field code)"; image_url="$(field imageUrl)"; validation_url="$(field validationUrl)"
[[ "$(field participantName)" == "$alice_name" ]] && ok "nome da participante no certificado" || bad "nome divergente"
[[ "$code" =~ ^EH-[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$ ]] && ok "código de autenticação $code" || bad "código mal formado: $code"

http POST /api/v1/certificates "$org_token" "$(issue_body "$alice_id" "$alice_name")"
check "emissão repetida é idempotente" 200
[[ "$(field code)" == "$code" ]] && ok "mesmo código na repetição" || bad "repetição gerou outro código"

# ---------- RN07: isolamento ----------
http POST /api/v1/certificates "$other_org_token" "$(issue_body "$alice_id" "$alice_name")"
check "organizador de outra organização não emite" 404
http GET "/api/v1/certificates/$cert_id" "$other_org_token"; check "organizador de outra organização não lê" 404
http GET "/api/v1/certificates/$cert_id" "$bruno_token";     check "outro participante não lê" 404
http GET "/api/v1/certificates/$cert_id" "$bruno_token" "" "X-User-Id: $alice_id"
check "X-User-Id forjado é descartado pelo gateway" 404
http GET /api/v1/certificates/managed "$alice_token";        check "participante não lista os da organização" 403

# ---------- consultas ----------
http GET /api/v1/certificates/me "$alice_token";      check "certificados da participante" 200
body_has "$cert_id" && ok "certificado aparece em /me" || bad "certificado ausente em /me"
http GET /api/v1/certificates/managed "$org_token";   check "certificados da organização" 200
body_has "$cert_id" && ok "certificado aparece em /managed" || bad "certificado ausente em /managed"
http GET "/api/v1/certificates/$cert_id" "$org_token"; check "organizador lê o certificado" 200

http GET "$image_url" "$alice_token"; check "imagem do certificado" 200
grep -qi '^content-type: image/png' "$tmp/headers" && ok "content-type image/png" || bad "content-type não é PNG"
[[ "$(head -c 8 "$tmp/body" | od -An -tx1 | tr -d ' \n')" == "89504e470d0a1a0a" ]] \
  && ok "assinatura PNG ($(wc -c < "$tmp/body") bytes)" || bad "arquivo não é PNG"

# ---------- validação pública ----------
http GET "$validation_url"; check "validação pública sem token" 200
[[ "$(field valid)" == "true" ]] && ok "código válido → true" || bad "código válido retornou $(field valid)"
lower="$(tr 'A-Z' 'a-z' <<<"${code//-/}")"
http GET "/api/v1/public/certificates/validate/$lower"
[[ "$(field valid)" == "true" ]] && ok "código em minúsculas e sem hífens → true" || bad "normalização falhou"
last="${code: -1}"; [[ "$last" == "0" ]] && swap=1 || swap=0
http GET "/api/v1/public/certificates/validate/${code%?}$swap"
[[ "$(field valid)" == "false" ]] && ok "código adulterado → false" || bad "código adulterado foi aceito"
http GET "/api/v1/public/certificates/validate/nao-existe"
[[ "$(field valid)" == "false" ]] && ok "código inexistente → false" || bad "código inexistente foi aceito"
http GET /api/v1/public/events; check "rotas públicas do catálogo continuam no catálogo" 200

# ---------- evento certificate.issued publicado (outbox) ----------
published=""
for _ in $(seq 1 15); do
  published="$(in_pod "$cert_id" <<'PY'
import sys
from sqlalchemy import create_engine, text
from app.config import settings
engine = create_engine(settings.database_url)
with engine.connect() as c:
    row = c.execute(text("SELECT event_type, published_at IS NOT NULL FROM outbox_events WHERE aggregate_id = :id"),
                    {"id": sys.argv[1]}).first()
print("yes" if row and row[0] == "certificate.issued" and row[1] else "no")
PY
)"
  [[ "$published" == yes ]] && break
  sleep 1
done
[[ "$published" == yes ]] && ok "certificate.issued publicado no RabbitMQ (outbox)" || bad "certificate.issued não publicado"

# ---------- remoção e reemissão ----------
http DELETE "/api/v1/certificates/$cert_id"; check "remoção sem token" 401
http DELETE "/api/v1/certificates/$cert_id" "$alice_token"; check "participante não remove certificado" 403
http DELETE "/api/v1/certificates/$cert_id" "$other_org_token"; check "outra organização não remove certificado" 404
http DELETE "/api/v1/certificates/$cert_id" "$org_token"; require "organizador remove certificado" 204
http GET "/api/v1/certificates/$cert_id" "$alice_token"; check "certificado removido não pode ser consultado" 404
http GET "$image_url" "$alice_token"; check "imagem removida não pode ser baixada" 404
http GET "$validation_url"; check "consulta de código removido" 200
[[ "$(field valid)" == false ]] && ok "código removido fica inválido" || bad "código removido continua válido"
http GET /api/v1/certificates/me "$alice_token"; check "consulta após remoção" 200
body_has "$cert_id" && bad "certificado removido aparece em /me" || ok "certificado removido sai da lista"
http POST /api/v1/certificates "$org_token" "$(issue_body "$alice_id")"
require "reemissão para o mesmo participante e destino" 201
[[ "$(field id)" != "$cert_id" && "$(field code)" != "$code" ]] \
  && ok "reemissão gera outro ID e código" || bad "reemissão reutilizou o certificado removido"
http GET "$validation_url"
[[ "$(field valid)" == false ]] && ok "reemissão não revalida o código antigo" || bad "código antigo revalidado"

# ---------- limpeza ----------
http POST "/api/v1/events/$event_id/cancel" "$org_token" '{"reason":"Fim do teste de certificados"}'
check "cancelamento do evento de teste" 200

echo
[[ $fail -eq 0 ]] && echo "certificados: todos os testes passaram" || echo "certificados: houve falhas"
exit $fail
