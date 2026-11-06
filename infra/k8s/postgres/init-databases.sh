#!/bin/sh
# Database per service: um banco e um usuário por serviço na mesma instância.
# Cada usuário só conecta no próprio banco (CONNECT revogado de PUBLIC).
# Idempotente: roda no primeiro boot (docker-entrypoint-initdb.d) e pode ser
# reexecutado com `make db-bootstrap` ao adicionar um serviço novo.
set -eu

for svc in $SERVICE_DATABASES; do
  var="$(echo "$svc" | tr '[:lower:]-' '[:upper:]_')_DB_PASSWORD"
  eval "password=\${$var:?defina $var no secret do postgres}"

  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
    -v svc="$svc" -v password="$password" <<'SQL'
SELECT format('CREATE ROLE %I LOGIN', :'svc')
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = :'svc') \gexec
SELECT format('ALTER ROLE %I PASSWORD %L', :'svc', :'password') \gexec
SELECT format('CREATE DATABASE %I OWNER %I', :'svc', :'svc')
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = :'svc') \gexec
SELECT format('REVOKE ALL ON DATABASE %I FROM PUBLIC', :'svc') \gexec
SQL
  echo "banco '$svc' pronto"
done
