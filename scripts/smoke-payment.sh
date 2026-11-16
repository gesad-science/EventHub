#!/usr/bin/env bash
# Fluxo de pagamento ponta a ponta. O script faz o papel do Registration: chama o POST /payments
# interno de dentro do cluster e publica eventos registration.* no RabbitMQ. O pagamento é feito
# pelo checkout hospedado (via gateway), e a cobrança é consultada pelo gateway com o JWT do participante.
set -euo pipefail
GW="${GATEWAY_URL:-http://$(minikube -p "${MINIKUBE_PROFILE:-eventhub}" ip):30080}"
NS=eventhub
fail=0

check() { # descrição, esperado, obtido
  if [[ "$2" == "$3" ]]; then echo "ok   $1 ($3)"; else echo "FAIL $1: esperado $2, veio $3"; fail=1; fi
}
status() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
# Lê um campo (a.b.c) do JSON na entrada padrão.
field() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{let v=JSON.parse(s);for(const k of process.argv[1].split("."))v=v?.[k];console.log(typeof v==="object"&&v!==null?JSON.stringify(v):v)})' "$1"; }

# Requisição como o Registration faria: imprime o status e o corpo em linhas separadas. Roda dentro do
# pod do Payment em 127.0.0.1, porque a NetworkPolicy só deixa o Traefik e o Registration chegarem no Service.
internal() { # método, caminho, corpo
  printf '%s' "${3:-}" | kubectl -n "$NS" exec -i deploy/payment -- python -c '
import sys, httpx
body = sys.stdin.read()
r = httpx.request(sys.argv[1], "http://127.0.0.1:8000" + sys.argv[2], content=body or None,
                  headers={"content-type": "application/json"}, timeout=10)
print(r.status_code); print(r.text)' "$1" "$2"
}
# Tenta abrir uma conexão de dentro de um pod: imprime o status HTTP ou "bloqueado".
reach_from_python() { # deployment, url
  kubectl -n "$NS" exec "deploy/$1" -- python -c '
import sys, httpx
try: print(httpx.get(sys.argv[1], timeout=3).status_code)
except httpx.TransportError: print("bloqueado")' "$2"
}
reach_from_node() { # deployment, url
  kubectl -n "$NS" exec "deploy/$1" -- node -e '
fetch(process.argv[1], { signal: AbortSignal.timeout(3000) }).then((r) => console.log(r.status), () => console.log("bloqueado"))' "$2"
}
# API de management do RabbitMQ, com as credenciais que o pod do payment já tem.
rmq() { # método, caminho, corpo
  printf '%s' "${3:-}" | kubectl -n "$NS" exec -i deploy/payment -- python -c '
import os, sys, httpx
body = sys.stdin.read()
r = httpx.request(sys.argv[1], "http://rabbitmq:15672/api" + sys.argv[2], content=body or None,
                  auth=(os.environ["RABBITMQ_USER"], os.environ["RABBITMQ_PASSWORD"]),
                  headers={"content-type": "application/json"}, timeout=10)
r.raise_for_status(); print(r.text)' "$1" "$2" >/dev/null
}
rmq_get() { # fila -> mensagens (JSON)
  kubectl -n "$NS" exec deploy/payment -- python -c '
import os, sys, httpx
r = httpx.post(f"http://rabbitmq:15672/api/queues/%2F/{sys.argv[1]}/get",
               json={"count": 50, "ackmode": "ack_requeue_false", "encoding": "auto"},
               auth=(os.environ["RABBITMQ_USER"], os.environ["RABBITMQ_PASSWORD"]), timeout=10)
r.raise_for_status(); print(r.text)' "$1"
}
publish_registration_event() { # tipo, registrationId
  local event
  event=$(printf '{"eventId":"%s","type":"%s","version":1,"occurredAt":"%s","traceparent":null,"payload":{"registrationId":"%s"}}' \
    "$(uuid)" "$1" "$(date -u +%FT%TZ)" "$2")
  rmq POST /exchanges/%2F/eventhub.events/publish \
    "$(node -e 'console.log(JSON.stringify({properties:{content_type:"application/json"},routing_key:process.argv[1],payload:process.argv[2],payload_encoding:"string"}))' "$1" "$event")"
}
uuid() { node -e 'console.log(require("node:crypto").randomUUID())'; }

create_payment() { # registrationId, userId, centavos
  internal POST /payments "{\"registrationId\":\"$1\",\"userId\":\"$2\",\"amountCents\":$3,\"description\":\"Smoke test\"}"
}
wait_status() { # id, status esperado
  local s=""
  for _ in $(seq 1 40); do
    s=$(curl -s "$GW/payments/$1" -H "authorization: Bearer $token" | field status)
    [[ "$s" == "$2" ]] && break
    sleep 0.5
  done
  echo "$s"
}

echo "gateway: $GW"
check "health do payment (com banco)" 200 "$(status "$GW/health/payment")"
check "health do fake-provider" 200 "$(status "$GW/health/fake-provider")"
check "POST /payments não é exposto no gateway" 404 "$(status -X POST "$GW/payments" -H 'content-type: application/json' -d '{}')"
# NetworkPolicies: só o Traefik e o Registration chegam no Payment; o provedor só sai para o Traefik.
check "outro serviço (identity) não alcança o Payment" bloqueado "$(reach_from_node identity http://payment/health)"
check "provedor não alcança o Payment sem passar pelo gateway" bloqueado "$(reach_from_python fake-provider http://payment/health)"
check "provedor não alcança outros serviços" bloqueado "$(reach_from_python fake-provider http://identity/health)"
check "Payment alcança a API do provedor" 200 "$(reach_from_python payment http://fake-provider/health)"

email="pay-$(date +%s)@example.com"
curl -sf -X POST "$GW/auth/register" -H 'content-type: application/json' \
  -d "{\"email\":\"$email\",\"name\":\"Pagante\",\"password\":\"senha-forte-123\"}" >/dev/null
token=$(curl -sf -X POST "$GW/auth/login" -H 'content-type: application/json' \
  -d "{\"email\":\"$email\",\"password\":\"senha-forte-123\"}" | field accessToken)
user_id=$(curl -sf "$GW/auth/me" -H "authorization: Bearer $token" | field id)
other_token=$(curl -sf -X POST "$GW/auth/login" -H 'content-type: application/json' \
  -d '{"email":"staff@eventhub.local","password":"eventhub-demo"}' | field accessToken)

# Fila temporária ligada a payment.# para ver os eventos publicados pelo outbox (some sozinha em 2 min).
queue="smoke.payment.$(date +%s)"
rmq PUT "/queues/%2F/$queue" '{"durable":false,"auto_delete":false,"arguments":{"x-expires":120000}}'
rmq POST "/bindings/%2F/e/eventhub.events/q/$queue" '{"routing_key":"payment.#"}'

# 1) Cartão 4242: aprovado.
reg_ok="smoke-$(date +%s)-ok"
out=$(create_payment "$reg_ok" "$user_id" 8990)
check "Registration cria a cobrança" 201 "$(head -1 <<<"$out")"
pay_ok=$(tail -1 <<<"$out" | field id)
checkout_path="/provider/checkout/$(tail -1 <<<"$out" | field checkoutUrl | sed 's#.*/provider/checkout/##')"
again=$(create_payment "$reg_ok" "$user_id" 8990)
check "repetir o POST /payments é idempotente" "200 $pay_ok" "$(head -1 <<<"$again") $(tail -1 <<<"$again" | field id)"
check "checkout hospedado abre pelo gateway" 200 "$(status "$GW$checkout_path")"
check "cartão desconhecido não finaliza o checkout" 422 "$(status -X POST "$GW$checkout_path/pay" \
  -H 'content-type: application/json' -d '{"cardNumber":"5555 5555 5555 4444"}')"
paid=$(curl -s -X POST "$GW$checkout_path/pay" -H 'content-type: application/json' -d '{"cardNumber":"4242 4242 4242 4242"}' | field status)
check "provedor aprova o 4242" approved "$paid"
check "webhook chega pelo Traefik e confirma a cobrança" CONFIRMED "$(wait_status "$pay_ok" CONFIRMED)"
check "GET /payments/{id} sem token" 401 "$(status "$GW/payments/$pay_ok")"
check "GET /payments/{id} de outro usuário" 404 "$(status "$GW/payments/$pay_ok" -H "authorization: Bearer $other_token")"
check "lista por registrationId" "$pay_ok" "$(curl -s "$GW/payments?registrationId=$reg_ok" -H "authorization: Bearer $token" | field 0.id)"

# 2) Cartão 1111: recusado.
reg_no="smoke-$(date +%s)-declined"
out=$(create_payment "$reg_no" "$user_id" 4500)
pay_no=$(tail -1 <<<"$out" | field id)
checkout_path_no="/provider/checkout/$(tail -1 <<<"$out" | field checkoutUrl | sed 's#.*/provider/checkout/##')"
paid=$(curl -s -X POST "$GW$checkout_path_no/pay" -H 'content-type: application/json' -d '{"cardNumber":"1111 1111 1111 1111"}' | field status)
check "provedor recusa o 1111" declined "$paid"
check "cobrança recusada" DECLINED "$(wait_status "$pay_no" DECLINED)"

# 3) registration.expired antes de pagar: cobrança expira e o checkout é cancelado no provedor.
reg_exp="smoke-$(date +%s)-expired"
out=$(create_payment "$reg_exp" "$user_id" 3000)
pay_exp=$(tail -1 <<<"$out" | field id)
checkout_path_exp="/provider/checkout/$(tail -1 <<<"$out" | field checkoutUrl | sed 's#.*/provider/checkout/##')"
publish_registration_event registration.expired "$reg_exp"
check "registration.expired expira a cobrança" EXPIRED "$(wait_status "$pay_exp" EXPIRED)"
sleep 1
check "checkout cancelado não aceita pagamento" 409 "$(status -X POST "$GW$checkout_path_exp/pay" \
  -H 'content-type: application/json' -d '{"cardNumber":"4242 4242 4242 4242"}')"

# 4) registration.refund_requested sobre a cobrança confirmada: estorno.
publish_registration_event registration.refund_requested "$reg_ok"
check "refund_requested estorna a cobrança" REFUNDED "$(wait_status "$pay_ok" REFUNDED)"

check "webhook com assinatura inválida" 401 "$(status -X POST "$GW/webhooks/provider" -H 'content-type: application/json' \
  -H 'provider-signature: t=1,v1=00' -d '{}')"

# Eventos publicados pelo outbox no exchange eventhub.events.
sleep 2
events=$(rmq_get "$queue" | node -e '
let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{
  for (const m of JSON.parse(s)) { const e = JSON.parse(m.payload); console.log(m.routing_key, e.payload.registrationId) }})')
grep -q "^payment.confirmed $reg_ok$" <<<"$events" && echo "ok   evento payment.confirmed publicado" || { echo "FAIL sem payment.confirmed"; fail=1; }
grep -q "^payment.declined $reg_no$" <<<"$events" && echo "ok   evento payment.declined publicado" || { echo "FAIL sem payment.declined"; fail=1; }
grep -q "^payment.refunded $reg_ok$" <<<"$events" && echo "ok   evento payment.refunded publicado" || { echo "FAIL sem payment.refunded"; fail=1; }
rmq DELETE "/queues/%2F/$queue"

exit $fail
