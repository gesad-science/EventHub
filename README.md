# EventHub

Plataforma de eventos acadêmicos em microsserviços (Trabalho 2 de Arquitetura). Roda num Kubernetes local com minikube.

## Pré-requisitos

- Docker
- [minikube](https://minikube.sigs.k8s.io/docs/start/), `kubectl` e `helm`
- Node 22+ e Yarn 1 (só para desenvolver os serviços fora do cluster)
- `openssl`

O cluster usa 4 CPUs e 4 GB de RAM (`scripts/up.sh`).

## Subir tudo

```bash
make up      # cria o cluster, gera os segredos, instala o Traefik, builda as imagens e aplica os manifests
make smoke   # teste ponta a ponta pelo gateway
```

O gateway fica em `http://$(minikube -p eventhub ip):30080`. No WSL, para acessar do Windows, use `make port-forward` e abra `http://localhost:8080`.

Outros comandos:

| Comando | O que faz |
|---|---|
| `make build` | rebuilda as imagens e reinicia os deployments |
| `make deploy` | reaplica os manifests (`kubectl apply -k infra/k8s`) |
| `make status` | pods, services e rotas |
| `make logs s=identity` | logs de um serviço |
| `make dashboard` | dashboard do Traefik em http://localhost:9000/dashboard/ |
| `make rabbitmq-ui` | management do RabbitMQ em http://localhost:15672 |
| `make psql` | psql como superusuário |
| `make db-bootstrap` | cria os bancos/usuários que faltarem (ao adicionar um serviço) |
| `make test` | testes unitários |
| `make down` / `make destroy` | para o cluster / apaga o cluster e os dados |

Os segredos ficam em `infra/k8s/secrets/` (gerados por `scripts/gen-secrets.sh`, fora do git; o repositório só tem os `.example`). As credenciais do RabbitMQ estão em `infra/k8s/secrets/rabbitmq.env`.

## O que já está rodando

```
cliente ──► Traefik (NodePort 30080)
              │  strip-identity-headers ─► jwt-auth (ForwardAuth) ──► auth-verifier ──JWKS──► identity
              ▼
          identity / whoami (e, depois, catalog, registration, payment...)

PostgreSQL: um banco e um usuário por serviço (identity, catalog, registration, payment)
RabbitMQ:   exchange topic eventhub.events + DLX eventhub.dlx, uma fila quorum por serviço com DLQ
```

| Componente | Tecnologia | Papel |
|---|---|---|
| Traefik | Helm chart `traefik/traefik` 42.1.2 (Traefik v3.7) | único ponto de entrada; roteia por `IngressRoute`, rate limit no login |
| identity | TS / Fastify + `pg` + `jose` | cadastro, login, emissão do JWT RS256, JWKS público |
| auth-verifier | TS / Fastify + `jose` | ForwardAuth: valida o JWT e devolve `X-User-Id`, `X-User-Email`, `X-User-Roles`, `X-Org-Id` |
| whoami | `traefik/whoami` | eco de headers, só para demonstrar o gateway |
| PostgreSQL 17 | StatefulSet | database per service |
| RabbitMQ 4.1 | StatefulSet | broker, topologia declarada em `infra/k8s/rabbitmq/topology.json` |

### Autenticação

- `POST /auth/register` `{ email, name, password }` cria um **participant**.
- `POST /auth/login` `{ email, password }` devolve `{ accessToken, tokenType, expiresIn }` (1 h).
- `GET /auth/me` (protegida) devolve o usuário do token.
- `GET /.well-known/jwks.json` publica a chave pública.
- `GET /auth/docs` abre o OpenAPI do identity.

Health checks pelo gateway (sem token): `GET /health/identity` (também testa a conexão com o banco) e `GET /health/auth-verifier`.

Usuários de demonstração (senha `eventhub-demo`, em `infra/k8s/secrets/identity.env`): `organizer@eventhub.local` e `staff@eventhub.local`, ambos na organização `00000000-0000-4000-8000-000000000001`.

```bash
GW=http://$(minikube -p eventhub ip):30080
TOKEN=$(curl -s -X POST $GW/auth/login -H 'content-type: application/json' \
  -d '{"email":"organizer@eventhub.local","password":"eventhub-demo"}' | jq -r .accessToken)
curl -s $GW/auth/me -H "authorization: Bearer $TOKEN"
curl -s $GW/whoami -H "authorization: Bearer $TOKEN"   # mostra os X-User-* injetados
```

### Como proteger a rota de um serviço novo

Na `IngressRoute` do serviço, use os middlewares `strip-identity-headers` e depois `jwt-auth` (ou `jwt-auth-organizer`, que exige `organizer` ou `staff`). O serviço lê a identidade dos headers `X-User-*` e faz a autorização fina (por exemplo, RN07: `X-Org-Id` igual ao `org_id` do evento). Para outra combinação de papéis, crie um middleware com `address: http://auth-verifier.eventhub.svc.cluster.local/verify?roles=<papel1>,<papel2>`.

O `strip-identity-headers` precisa vir antes: ele apaga headers `X-User-*` mandados pelo cliente, que senão chegariam ao serviço quando o token não tem aquele claim.

## Estrutura

```
services/<serviço>/   código de cada serviço (projeto Yarn independente, com Dockerfile)
infra/helm/           values do Traefik
infra/k8s/            manifests (Kustomize): postgres, rabbitmq, serviços, gateway
scripts/              up, build das imagens, geração de segredos, smoke test
docs/                 enunciado e diagrama de arquitetura
```

Para adicionar um serviço: crie `services/<nome>/` com Dockerfile, adicione o nome em `scripts/build-images.sh`, crie `infra/k8s/<nome>/deployment.yaml` e a rota em `infra/k8s/gateway/routes.yaml`, e inclua o arquivo no `infra/k8s/kustomization.yaml`. Se ele tiver banco, o banco e o usuário já existem (`<nome>`, senha `<NOME>_DB_PASSWORD` no secret `postgres-credentials`).
 — Microserviço de Catálogo

Eventos (RF02), Programação (RF03) e Consulta/Busca (RF04). FastAPI + SQLAlchemy 2 + PostgreSQL 16.

## Executar
    docker compose up --build
- API: http://localhost:8000 — Swagger: http://localhost:8000/docs
- Postgres próprio do serviço: localhost:5433 (user/senha/db: `catalog`)

## Endpoints
**Organizador** (header `X-Organization-Id`, a ser injetado pelo gateway/identidade)
- `POST /api/v1/events` · `GET /api/v1/events` · `GET|PATCH /api/v1/events/{id}`
- `POST /api/v1/events/{id}/publish` · `POST /api/v1/events/{id}/cancel`
- `POST|GET /api/v1/events/{id}/activities`
- `GET|PATCH|DELETE /api/v1/activities/{id}` · `POST /api/v1/activities/{id}/cancel`

**Público**
- `GET /api/v1/public/events?q=&city=&modality=&starts_from=&starts_until=&page=&size=`
- `GET /api/v1/public/events/{id|slug}`
- `GET /api/v1/public/events/{id|slug}/activities?type=&day=&location=&only_available=`
- `GET /api/v1/public/activities/{id}`

**Interno** (serviço de Inscrições)
- `POST /internal/activities/{id}/seats/reserve|release` — atualização atômica, sem overbooking

## Regras principais
- Evento: DRAFT → PUBLISHED → CANCELLED. Publicar exige descrição e local/URL conforme modalidade.
- Cancelar evento cancela suas atividades em cascata.
- Atividade deve estar dentro do período do evento; `capacity` nulo = ilimitado.
- `registration_status`: OPEN, NOT_OPEN_YET, CLOSED, SOLD_OUT, NOT_REQUIRED, CANCELLED.

## Próximos passos sugeridos
Alembic para migrações, autenticação JWT real, eventos de domínio (broker) em publish/cancel, testes com Postgres (testcontainers).
