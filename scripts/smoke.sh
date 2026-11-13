#!/usr/bin/env bash
# Teste ponta a ponta pelo gateway: cadastro, login, rotas protegidas e headers forjados.
set -euo pipefail
GW="${GATEWAY_URL:-http://$(minikube -p "${MINIKUBE_PROFILE:-eventhub}" ip):30080}"
email="smoke-$(date +%s)@example.com"
fail=0

check() { # descrição, status esperado, status obtido
  if [[ "$2" == "$3" ]]; then echo "ok   $1 ($3)"; else echo "FAIL $1: esperado $2, veio $3"; fail=1; fi
}
status() { curl -s -o /dev/null -w '%{http_code}' "$@"; }
json() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s)[process.argv[1]]))' "$1"; }

echo "gateway: $GW"
check "health do identity (com banco)" 200 "$(status "$GW/health/identity")"
check "health do auth-verifier" 200 "$(status "$GW/health/auth-verifier")"
check "health do Checkin (CouchDB e broker)" 200 "$(status "$GW/health/checkin")"
check "cadastro" 201 "$(status -X POST "$GW/auth/register" -H 'content-type: application/json' \
  -d "{\"email\":\"$email\",\"name\":\"Smoke\",\"password\":\"senha-forte-123\"}")"
check "cadastro duplicado" 409 "$(status -X POST "$GW/auth/register" -H 'content-type: application/json' \
  -d "{\"email\":\"$email\",\"name\":\"Smoke\",\"password\":\"senha-forte-123\"}")"
check "login com senha errada" 401 "$(status -X POST "$GW/auth/login" -H 'content-type: application/json' \
  -d "{\"email\":\"$email\",\"password\":\"errada-errada\"}")"

token=$(curl -sf -X POST "$GW/auth/login" -H 'content-type: application/json' \
  -d "{\"email\":\"$email\",\"password\":\"senha-forte-123\"}" | json accessToken)
[[ -n "$token" ]] && echo "ok   login (token recebido)" || { echo "FAIL login"; exit 1; }

check "JWKS público" 200 "$(status "$GW/.well-known/jwks.json")"
check "/auth/me sem token" 401 "$(status "$GW/auth/me")"
check "/auth/me com token adulterado" 401 "$(status "$GW/auth/me" -H "authorization: Bearer ${token}x")"
check "/auth/me com token" 200 "$(status "$GW/auth/me" -H "authorization: Bearer $token")"
check "/auth/me só com X-User-Id forjado" 401 "$(status "$GW/auth/me" -H 'x-user-id: 00000000-0000-0000-0000-000000000000')"

echoed=$(curl -s "$GW/whoami" -H "authorization: Bearer $token" -H 'x-org-id: org-forjada')
grep -qi '^X-User-Email: '"$email" <<<"$echoed" && echo "ok   whoami recebeu X-User-Email" || { echo "FAIL whoami sem X-User-Email"; fail=1; }
grep -qi '^X-Org-Id:' <<<"$echoed" && { echo "FAIL X-Org-Id forjado chegou ao serviço"; fail=1; } || echo "ok   X-Org-Id forjado foi removido"

check "rota de organizer com participant" 403 "$(status "$GW/whoami/organizer" -H "authorization: Bearer $token")"
org_token=$(curl -sf -X POST "$GW/auth/login" -H 'content-type: application/json' \
  -d '{"email":"organizer@eventhub.local","password":"eventhub-demo"}' | json accessToken)
check "rota de organizer com organizer" 200 "$(status "$GW/whoami/organizer" -H "authorization: Bearer $org_token")"

exit $fail
