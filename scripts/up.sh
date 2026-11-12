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
# Mesma tag :dev a cada build, então força os pods a pegarem a imagem nova.
kubectl -n eventhub rollout restart deployment/identity deployment/auth-verifier deployment/catalog-service deployment/registration deployment/payment deployment/fake-provider
kubectl -n eventhub rollout status statefulset/postgres --timeout=180s
kubectl -n eventhub rollout status statefulset/rabbitmq --timeout=300s
kubectl -n eventhub rollout status deployment/identity --timeout=180s
kubectl -n eventhub rollout status deployment/auth-verifier --timeout=120s
kubectl -n eventhub rollout status deployment/catalog-service --timeout=180s
kubectl -n eventhub rollout status deployment/registration --timeout=180s
kubectl -n eventhub rollout status deployment/payment --timeout=180s
kubectl -n eventhub rollout status deployment/fake-provider --timeout=120s
kubectl -n eventhub rollout status deployment/whoami --timeout=120s

echo
echo "Gateway: http://$(minikube -p "$profile" ip):30080  (ou 'make port-forward' -> http://localhost:8080)"
