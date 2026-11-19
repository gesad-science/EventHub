#!/usr/bin/env bash
# Gera os segredos locais em infra/k8s/secrets/ (fora do git). Não sobrescreve arquivos existentes.
set -euo pipefail
dir="$(cd "$(dirname "$0")/.." && pwd)/infra/k8s/secrets"
mkdir -p "$dir"

rand() { openssl rand -hex 24; }

write_once() {
  local file="$dir/$1"
  if [[ -e "$file" ]]; then echo "mantido: $file"; return; fi
  cat > "$file"
  chmod 600 "$file"
  echo "gerado:  $file"
}

# Acrescenta uma chave que falte num arquivo já existente (serviço novo em cluster antigo).
ensure_key() {
  local file="$dir/$1" key="$2"
  if ! grep -q "^$key=" "$file"; then
    echo "$key=$(rand)" >> "$file"
    echo "acrescentado: $key em $file"
  fi
}

write_once postgres.env <<EOT
POSTGRES_PASSWORD=$(rand)
IDENTITY_DB_PASSWORD=$(rand)
CATALOG_DB_PASSWORD=$(rand)
REGISTRATION_DB_PASSWORD=$(rand)
PAYMENT_DB_PASSWORD=$(rand)
CERTIFICATES_DB_PASSWORD=$(rand)
REPORTS_DB_PASSWORD=$(rand)
NOTIFICATION_DB_PASSWORD=$(rand)
EOT
ensure_key postgres.env CERTIFICATES_DB_PASSWORD
ensure_key postgres.env REPORTS_DB_PASSWORD
ensure_key postgres.env NOTIFICATION_DB_PASSWORD

write_once checkin.env <<EOT
COUCHDB_USER=checkin
COUCHDB_PASSWORD=$(rand)
EOT

write_once payment-couchdb.env <<EOT
COUCHDB_USER=payment
COUCHDB_PASSWORD=$(rand)
EOT

write_once rabbitmq.env <<EOT
RABBITMQ_USER=eventhub
RABBITMQ_PASSWORD=$(rand)
EOT

# Com definitions importadas no boot o RabbitMQ não cria o usuário padrão, então o usuário
# entra como definitions também (senha em hash SHA-256 com salt, formato do RabbitMQ).
if [[ -s "$dir/rabbitmq-users.json" ]]; then
  echo "mantido: $dir/rabbitmq-users.json"
else
  # shellcheck disable=SC1091
  source "$dir/rabbitmq.env"
  RABBITMQ_USER="$RABBITMQ_USER" RABBITMQ_PASSWORD="$RABBITMQ_PASSWORD" node -e '
    const { createHash, randomBytes } = require("node:crypto");
    const { RABBITMQ_USER: name, RABBITMQ_PASSWORD: password } = process.env;
    const salt = randomBytes(4);
    const hash = createHash("sha256").update(Buffer.concat([salt, Buffer.from(password)])).digest();
    console.log(JSON.stringify({
      users: [{ name, password_hash: Buffer.concat([salt, hash]).toString("base64"),
                hashing_algorithm: "rabbit_password_hashing_sha256", tags: ["administrator"] }],
      permissions: [{ user: name, vhost: "/", configure: ".*", write: ".*", read: ".*" }],
    }, null, 2));
  ' > "$dir/rabbitmq-users.json"
  chmod 600 "$dir/rabbitmq-users.json"
  echo "gerado:  $dir/rabbitmq-users.json"
fi

write_once identity.env <<EOT
DEMO_USERS_PASSWORD=eventhub-demo
EOT

# Compartilhados entre o Payment e o provedor simulado: API key do provedor e segredo HMAC do webhook.
write_once payment-provider.env <<EOT
PROVIDER_API_KEY=$(rand)
PROVIDER_WEBHOOK_SECRET=$(rand)
EOT

if [[ -e "$dir/jwt-private.pem" ]]; then
  echo "mantido: $dir/jwt-private.pem"
else
  openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$dir/jwt-private.pem" 2>/dev/null
  chmod 600 "$dir/jwt-private.pem"
  echo "gerado:  $dir/jwt-private.pem"
fi
