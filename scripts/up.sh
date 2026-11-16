#!/usr/bin/env bash
# Sobe tudo do zero: cluster, segredos, Traefik, imagens e manifests.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
profile="${MINIKUBE_PROFILE:-eventhub}"
traefik_chart_version=42.1.2

if ! minikube -p "$profile" status >/dev/null 2>&1; then
  minikube start -p "$profile" --driver=docker --cpus=4 --memory=4096
fi
kubectl config use-context "$profile" >/dev/null

"$root/scripts/gen-secrets.sh"

kubectl apply -f "$root/infra/k8s/namespace.yaml"
helm repo add traefik https://traefik.github.io/charts >/dev/null 2>&1 || true
helm repo update traefik >/dev/null
helm upgrade --install traefik traefik/traefik \
  --version "$traefik_chart_version" \
  --namespace eventhub \
  -f "$root/infra/helm/traefik-values.yaml" \
  --wait

"$root/scripts/build-images.sh"

kubectl apply -k "$root/infra/k8s"
kubectl -n eventhub rollout status statefulset/postgres --timeout=180s
# O init do Postgres só roda no primeiro boot; em clusters existentes cria os bancos que faltarem.
kubectl -n eventhub exec statefulset/postgres -- /docker-entrypoint-initdb.d/init-databases.sh
# Mesma tag :dev a cada build, então força os pods a pegarem a imagem nova.
kubectl -n eventhub rollout restart deployment/identity deployment/auth-verifier deployment/catalog-service deployment/registration deployment/payment deployment/fake-provider deployment/certificates deployment/checkin deployment/reports deployment/notification
kubectl -n eventhub rollout status statefulset/couchdb --timeout=300s
kubectl -n eventhub rollout status statefulset/rabbitmq --timeout=300s
kubectl -n eventhub rollout status deployment/identity --timeout=180s
kubectl -n eventhub rollout status deployment/auth-verifier --timeout=120s
kubectl -n eventhub rollout status deployment/catalog-service --timeout=180s
kubectl -n eventhub rollout status deployment/registration --timeout=180s
kubectl -n eventhub rollout status deployment/payment --timeout=180s
kubectl -n eventhub rollout status deployment/fake-provider --timeout=120s
kubectl -n eventhub rollout status deployment/certificates --timeout=180s
kubectl -n eventhub rollout status deployment/checkin --timeout=180s
kubectl -n eventhub rollout status deployment/reports --timeout=180s
kubectl -n eventhub rollout status deployment/mailpit --timeout=180s
kubectl -n eventhub rollout status deployment/notification --timeout=180s
kubectl -n eventhub rollout status deployment/whoami --timeout=120s

echo
echo "Gateway: http://$(minikube -p "$profile" ip):30080  (ou 'make port-forward' -> http://localhost:8080)"
