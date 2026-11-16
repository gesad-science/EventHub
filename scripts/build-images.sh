#!/usr/bin/env bash
# Builda as imagens dentro do nó do minikube (imagePullPolicy: Never, sem registry).
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
profile="${MINIKUBE_PROFILE:-eventhub}"

services=("$@")
[[ ${#services[@]} -eq 0 ]] && services=(identity auth-verifier catalog-service registration payment fake-provider certificates checkin reports notification)

for svc in "${services[@]}"; do
  echo "==> build eventhub/$svc:dev"
  minikube -p "$profile" image build -t "eventhub/$svc:dev" "$root/services/$svc"
done
