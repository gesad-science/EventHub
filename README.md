# EventHub

Plataforma de eventos acadêmicos em microsserviços (Trabalho 2 de Arquitetura). Roda num Kubernetes local com minikube.

## Pré-requisitos

- Docker
- [minikube](https://minikube.sigs.k8s.io/docs/start/), `kubectl` e `helm`
- Node 22+ e Yarn 1 (só para desenvolver os serviços TS fora do cluster; o `make smoke` também usa o Node)
- [uv](https://docs.astral.sh/uv/) (só para desenvolver os serviços Python fora do cluster)
- `openssl`

O cluster usa 4 CPUs e 4 GB de RAM (`scripts/up.sh`).

## Subir tudo

```bash
make up      # cria o cluster, gera os segredos, instala o Traefik, builda as imagens e aplica os manifests
make smoke   # teste ponta a ponta pelo gateway (auth + fluxo de pagamento)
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
| `make smoke-payment` | só o fluxo de pagamento (Payment + provedor simulado + RabbitMQ) |
| `make test` | testes unitários (os do payment com banco rodam se `TEST_DATABASE_URL` estiver definido) |
| `make down` / `make destroy` | para o cluster / apaga o cluster e os dados |

Os segredos ficam em `infra/k8s/secrets/` (gerados por `scripts/gen-secrets.sh`, fora do git; o repositório só tem os `.example`). As credenciais do RabbitMQ estão em `infra/k8s/secrets/rabbitmq.env`.

## O que já está rodando

```
cliente ──► Traefik (NodePort 30080)
              │  strip-identity-headers ─► jwt-auth (ForwardAuth) ──► auth-verifier ──JWKS──► identity
              ▼
          identity / whoami / payment / fake-provider (checkout) (e, depois, catalog, registration...)

Registration ──POST /payments (interno)──► payment ──API──► fake-provider ──webhook HMAC──► Traefik ──► payment

PostgreSQL: um banco e um usuário por serviço (identity, catalog, registration, payment)
RabbitMQ:   exchange topic eventhub.events + DLX eventhub.dlx, uma fila quorum por serviço com DLQ
```

| Componente | Tecnologia | Papel |
|---|---|---|
| Traefik | Helm chart `traefik/traefik` 42.1.2 (Traefik v3.7) | único ponto de entrada; roteia por `IngressRoute`, rate limit no login |
| identity | TS / Fastify + `pg` + `jose` | cadastro, login, emissão do JWT RS256, JWKS público |
| auth-verifier | TS / Fastify + `jose` | ForwardAuth: valida o JWT e devolve `X-User-Id`, `X-User-Email`, `X-User-Roles`, `X-Org-Id` |
| payment | Python / FastAPI + `asyncpg` + `aio-pika` | cobranças (RF07): checkout no provedor, webhook, outbox, consumo de `registration.*`; detalhes em [services/payment](services/payment/README.md) |
| fake-provider | Python / FastAPI | provedor de pagamento simulado (sistema externo): checkout hospedado, cartões de teste e webhook assinado |
| whoami | `traefik/whoami` | eco de headers, só para demonstrar o gateway |
| PostgreSQL 17 | StatefulSet | database per service |
| RabbitMQ 4.1 | StatefulSet | broker, topologia declarada em `infra/k8s/rabbitmq/topology.json` |

### Autenticação

- `POST /auth/register` `{ email, name, password }` cria um **participant**.
- `POST /auth/login` `{ email, password }` devolve `{ accessToken, tokenType, expiresIn }` (1 h).
- `GET /auth/me` (protegida) devolve o usuário do token.
- `GET /.well-known/jwks.json` publica a chave pública.
- `GET /auth/docs` abre o OpenAPI do identity.

Health checks pelo gateway (sem token): `GET /health/identity` e `GET /health/payment` (também testam a conexão com o banco), `GET /health/auth-verifier` e `GET /health/fake-provider`.

Usuários de demonstração (senha `eventhub-demo`, em `infra/k8s/secrets/identity.env`): `organizer@eventhub.local` e `staff@eventhub.local`, ambos na organização `00000000-0000-4000-8000-000000000001`.

```bash
GW=http://$(minikube -p eventhub ip):30080
TOKEN=$(curl -s -X POST $GW/auth/login -H 'content-type: application/json' \
  -d '{"email":"organizer@eventhub.local","password":"eventhub-demo"}' | jq -r .accessToken)
curl -s $GW/auth/me -H "authorization: Bearer $TOKEN"
curl -s $GW/whoami -H "authorization: Bearer $TOKEN"   # mostra os X-User-* injetados
```

### Pagamentos

O participante não chama o Payment: o Registration chama `POST /payments` direto no Service `payment` e devolve o `checkoutUrl`. Essa rota não existe no gateway, e a NetworkPolicy só deixa pods com `app=registration` e o Traefik chegarem no Payment. O participante paga na página do provedor simulado, em `/provider/checkout/{id}` no gateway. O resultado volta por webhook assinado (`POST /webhooks/provider`, sem JWT) e sai no RabbitMQ como `payment.confirmed`, `payment.declined` ou `payment.refunded`. O contrato completo está em [services/payment/README.md](services/payment/README.md).

| Cartão de teste | Resultado |
|---|---|
| `4242 4242 4242 4242` | aprovado |
| `1111 1111 1111 1111` | recusado (`card_declined`) |
| outro | erro de validação; o checkout continua aberto |

Pelo gateway, com o token de quem é dono da cobrança: `GET /payments?registrationId=...` e `GET /payments/{id}`. O OpenAPI fica em `/payments/docs`. O `checkoutUrl` usa `http://localhost:8080` (`make port-forward`). Para usar o IP do minikube: `kubectl -n eventhub set env deployment/fake-provider PUBLIC_URL=http://$(minikube -p eventhub ip):30080`.

Simulação de falhas (o `make deploy` volta tudo ao normal):

```bash
kubectl -n eventhub set env deployment/fake-provider PROVIDER_MODE=decline    # recusa qualquer cartão
kubectl -n eventhub set env deployment/fake-provider PROVIDER_MODE=timeout    # aceita e nunca responde: a reserva expira
kubectl -n eventhub set env deployment/fake-provider PROVIDER_LATENCY_MS=3000 # provedor lento: POST /payments dá 503 em ~1,5 s
kubectl -n eventhub scale deployment/fake-provider --replicas=0               # provedor fora: POST /payments dá 503 na hora
kubectl -n eventhub scale statefulset/rabbitmq --replicas=0                   # broker fora: pagamentos seguem, eventos ficam no outbox
```

### Como proteger a rota de um serviço novo

Na `IngressRoute` do serviço, use os middlewares `strip-identity-headers` e depois `jwt-auth` (ou `jwt-auth-organizer`, que exige `organizer` ou `staff`). O serviço lê a identidade dos headers `X-User-*` e faz a autorização fina (por exemplo, RN07: `X-Org-Id` igual ao `org_id` do evento). Para outra combinação de papéis, crie um middleware com `address: http://auth-verifier.eventhub.svc.cluster.local/verify?roles=<papel1>,<papel2>`.

O `strip-identity-headers` precisa vir antes: ele apaga headers `X-User-*` mandados pelo cliente, que senão chegariam ao serviço quando o token não tem aquele claim.

O CNI do minikube (kindnet) aplica NetworkPolicy. O Payment e o provedor simulado têm policies em `infra/k8s/<serviço>/networkpolicy.yaml`. Um serviço novo que precise chamar o Payment direto tem que entrar no `from` da policy `payment`.

## Estrutura

```
services/<serviço>/   código de cada serviço (projeto Yarn ou uv independente, com Dockerfile)
infra/helm/           values do Traefik
infra/k8s/            manifests (Kustomize): postgres, rabbitmq, serviços, gateway
scripts/              up, build das imagens, geração de segredos, smoke tests
docs/                 enunciado e diagrama de arquitetura
```

Para adicionar um serviço: crie `services/<nome>/` com Dockerfile, adicione o nome em `scripts/build-images.sh` e nos `rollout restart` do `scripts/up.sh` e do `Makefile`, crie `infra/k8s/<nome>/deployment.yaml` e a rota em `infra/k8s/gateway/routes.yaml`, e inclua o arquivo no `infra/k8s/kustomization.yaml`. Se ele tiver banco, o banco e o usuário já existem (`<nome>`, senha `<NOME>_DB_PASSWORD` no secret `postgres-credentials`).
