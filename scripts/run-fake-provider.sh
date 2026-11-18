#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
profile="${MINIKUBE_PROFILE:-eventhub}"
namespace="${NAMESPACE:-eventhub}"
port=8000
secrets="$root/infra/k8s/secrets/payment-provider.env"

if [[ ! -f "$secrets" ]]; then
  "$root/scripts/gen-secrets.sh"
fi

if ! kubectl -n "$namespace" get deployment payment >/dev/null 2>&1; then
  echo "Payment não está implantado; execute 'make up' antes de iniciar o Fake Provider." >&2
  exit 1
fi

host_ip="$(minikube -p "$profile" ssh -- 'getent hosts host.minikube.internal' | awk 'NR == 1 {print $1}')"
if [[ -z "$host_ip" ]] || ! ip -4 addr show | grep -Fq "inet $host_ip/"; then
  echo "Não foi possível determinar o endereço do host acessível pelo minikube." >&2
  exit 1
fi

gateway_url="${GATEWAY_URL:-http://$(minikube -p "$profile" ip):30080}"
set -a
# shellcheck disable=SC1090
source "$secrets"
set +a
export WEBHOOK_URL="${WEBHOOK_URL:-$gateway_url/webhooks/provider}"
export PUBLIC_URL="${PUBLIC_URL:-$gateway_url}"

echo "Fake Provider em http://$host_ip:$port (fora do cluster)"
echo "Checkout e webhook publicados via $gateway_url"
cd "$root/services/fake-provider"
exec uv run --locked uvicorn app.main:create_app --factory --host "$host_ip" --port "$port"
