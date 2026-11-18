#!/usr/bin/env bash
# Janela de manutencao: chamadas HTTP falham/repetem; mensagens permanecem no RabbitMQ.
set -euo pipefail
namespace="${NAMESPACE:-eventhub}"
job="payment-couchdb-migration"
root="$(cd "$(dirname "$0")/.." && pwd)"
if kubectl -n "$namespace" get job "$job" >/dev/null 2>&1; then
  echo "Job $job ja existe. Confira os logs antes de remove-lo para repetir a migracao." >&2
  exit 1
fi
if ! kubectl -n "$namespace" get deploy payment -o jsonpath='{.spec.template.spec.containers[0].env[*].name}' | grep -qw DATABASE_URL; then
  echo "O deployment nao usa PostgreSQL. Este comando serve apenas para a migracao inicial." >&2
  exit 1
fi
"$root/scripts/gen-secrets.sh"
"$root/scripts/build-images.sh" payment
kubectl kustomize "$root/infra/k8s" | python3 -c '
import sys, yaml, json
items = [r for r in yaml.safe_load_all(sys.stdin) if r and r["metadata"]["name"].startswith("payment-couchdb")]
print(json.dumps({"apiVersion":"v1","kind":"List","items":items}))
' | kubectl apply -f -
replicas="$(kubectl -n "$namespace" get deploy registration -o jsonpath='{.metadata.annotations.eventhub\.local/payment-migration-replicas}')"
if [[ -z "$replicas" ]]; then
  replicas="$(kubectl -n "$namespace" get deploy registration -o jsonpath='{.spec.replicas}')"
  kubectl -n "$namespace" annotate deployment/registration "eventhub.local/payment-migration-replicas=$replicas"
fi
couch_secret="$(kubectl -n "$namespace" get sts payment-couchdb -o jsonpath='{.spec.template.spec.containers[0].env[0].valueFrom.secretKeyRef.name}')"
postgres_secret="$(kubectl -n "$namespace" get sts postgres -o jsonpath='{.spec.template.spec.containers[0].envFrom[0].secretRef.name}')"
kubectl -n "$namespace" get secret "$couch_secret" "$postgres_secret" >/dev/null
kubectl -n "$namespace" scale deployment/registration deployment/payment --replicas=0
kubectl -n "$namespace" wait --for=delete pod -l app=registration --timeout=120s
kubectl -n "$namespace" wait --for=delete pod -l app=payment --timeout=120s
kubectl -n "$namespace" rollout status statefulset/payment-couchdb --timeout=300s

# Apenas nomes de secrets no manifesto; nenhuma credencial passa pelo terminal.
COUCH_SECRET="$couch_secret" POSTGRES_SECRET="$postgres_secret" NAMESPACE="$namespace" node <<'JS' | kubectl apply -f -
const {COUCH_SECRET, POSTGRES_SECRET, NAMESPACE} = process.env;
const secret = (name, resource, key) => ({name, valueFrom:{secretKeyRef:{name:resource,key}}});
console.log(JSON.stringify({
  apiVersion:'batch/v1',kind:'Job',metadata:{name:'payment-couchdb-migration',namespace:NAMESPACE},
  spec:{backoffLimit:0,template:{metadata:{labels:{app:'payment'}},spec:{restartPolicy:'Never',
    containers:[{name:'migrate',image:'eventhub/payment:dev',imagePullPolicy:'Never',
      command:['python','-m','app.migrate_postgres'], env:[
        secret('COUCHDB_USER',COUCH_SECRET,'COUCHDB_USER'),
        secret('COUCHDB_PASSWORD',COUCH_SECRET,'COUCHDB_PASSWORD'),
        secret('LEGACY_DB_PASSWORD',POSTGRES_SECRET,'PAYMENT_DB_PASSWORD'),
        {name:'LEGACY_DATABASE_URL',value:'postgresql://payment:$(LEGACY_DB_PASSWORD)@postgres:5432/payment'},
        {name:'COUCHDB_URL',value:'http://payment-couchdb:5984'},
        {name:'COUCHDB_DATABASE',value:'payment'},
        {name:'PROVIDER_API_KEY',value:'unused-migration'},
        {name:'PROVIDER_WEBHOOK_SECRET',value:'unused-migration'},
      ]}]
  }}}}));
JS
if ! kubectl -n "$namespace" wait --for=condition=complete "job/$job" --timeout=300s; then
  kubectl -n "$namespace" logs "job/$job"
  echo "Migracao falhou. Payment/Registration continuam parados para preservar os dados." >&2
  exit 1
fi
kubectl -n "$namespace" logs "job/$job"
kubectl kustomize "$root/infra/k8s" | python3 -c '
import sys, yaml, json
items = [r for r in yaml.safe_load_all(sys.stdin) if r and r["kind"] == "Deployment" and r["metadata"]["name"] == "payment"]
print(json.dumps({"apiVersion":"v1","kind":"List","items":items}))
' | kubectl apply -f -
kubectl -n "$namespace" rollout status deployment/payment --timeout=180s
kubectl -n "$namespace" scale deployment/registration --replicas="$replicas"
kubectl -n "$namespace" rollout status deployment/registration --timeout=180s
kubectl -n "$namespace" delete "job/$job"
kubectl -n "$namespace" annotate deployment/registration eventhub.local/payment-migration-replicas-
echo "Payment migrado para CouchDB. PostgreSQL legado preservado, sem exclusoes."
