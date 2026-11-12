# EventHub

Plataforma de eventos acadêmicos em microsserviços (Trabalho 2 de Arquitetura). Roda num Kubernetes local com minikube.

## Pré-requisitos

- Docker
- [minikube](https://minikube.sigs.k8s.io/docs/start/), `kubectl` e `helm`
- Node 22+ e Yarn 1 (só para desenvolver os serviços TS fora do cluster; os smoke tests também usam o Node)
- Python 3 (para os testes do catálogo)
- [uv](https://docs.astral.sh/uv/) (para o `make test` e para desenvolver o Payment e o provedor simulado fora do cluster)
- `openssl`

O cluster usa 4 CPUs e 4 GB de RAM (`scripts/up.sh`).

## Subir tudo

```bash
make up      # cria o cluster, gera os segredos, instala o Traefik, builda as imagens e aplica os manifests
make smoke   # teste ponta a ponta pelo gateway (auth, catálogo e fluxo de pagamento)
```

O gateway fica em `http://$(minikube -p eventhub ip):30080`. No WSL, para acessar do Windows, use `make port-forward` e abra `http://localhost:8080`.

Para testar o catálogo manualmente, siga o [roteiro pelo Swagger](docs/teste-manual-swagger.md).

Outros comandos:

| Comando | O que faz |
|---|---|
| `make build` | rebuilda as imagens e reinicia os deployments |
| `make deploy` | reaplica os manifests (`kubectl apply -k infra/k8s`) |
| `make smoke-catalog` | testa o catálogo e a autenticação pelo gateway |
| `make test-catalog-events` | testa publicação, rollback e recuperação do outbox no cluster |
| `make seed-catalog` | cria eventos publicados de demonstração pelo gateway |
| `make smoke-registration` | valida 200 requisições para 50 vagas, cascata, ocupação e expiração |
| `make test-registration-snapshots` | verifica ordenação, criação concorrente e capacidade; limpa os dados próprios do teste |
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
          identity / catalog-service / registration / payment / fake-provider (checkout) / whoami

registration ──POST /payments (interno, ainda não ligado)──► payment ──API──► fake-provider ──webhook HMAC──► Traefik ──► payment

PostgreSQL: um banco e um usuário por serviço (identity, catalog, registration, payment)
RabbitMQ:   exchange topic eventhub.events + DLX eventhub.dlx, uma fila quorum por serviço com DLQ
```

| Componente | Tecnologia | Papel |
|---|---|---|
| Traefik | Helm chart `traefik/traefik` 42.1.2 (Traefik v3.7) | único ponto de entrada; roteia por `IngressRoute`, rate limit no login |
| identity | TS / Fastify + `pg` + `jose` | cadastro, login, emissão do JWT RS256, JWKS público |
| auth-verifier | TS / Fastify + `jose` | ForwardAuth: valida o JWT e devolve `X-User-Id`, `X-User-Email`, `X-User-Roles`, `X-Org-Id` |
| catalog-service | Python / FastAPI + SQLAlchemy | eventos, atividades e consulta pública |
| registration | TS / NestJS + Prisma | inscrições em eventos e atividades, capacidade, cancelamento, outbox e expiração |
| payment | Python / FastAPI + `asyncpg` + `aio-pika` | cobranças (RF07): checkout no provedor, webhook, outbox, consumo de `registration.*`; detalhes em [services/payment](services/payment/README.md) |
| fake-provider | Python / FastAPI | provedor de pagamento simulado (sistema externo): checkout hospedado, cartões de teste e webhook assinado |
| whoami | `traefik/whoami` | eco de headers, só para demonstrar o gateway |
| PostgreSQL 17 | StatefulSet | database per service |
| RabbitMQ 4.1 | StatefulSet | broker, topologia declarada em `infra/k8s/rabbitmq/topology.json` |

### Autenticação

- `POST /auth/register` `{ email, name, password }` cria um **participant**.
- `POST /auth/register/organizer` `{ email, name, password, organizationName }`
  cria um **organizer** e uma nova organização atomicamente. Não permite escolher
  organização existente nem exige aprovação neste protótipo.
- `POST /auth/login` `{ email, password }` devolve `{ accessToken, tokenType, expiresIn }` (1 h).
- `GET /auth/me` (protegida) devolve o usuário do token.
- `GET /.well-known/jwks.json` publica a chave pública.
- `GET /auth/docs` abre o OpenAPI do identity.

Health checks pelo gateway (sem token): `GET /health/identity`, `GET /health/catalog` e `GET /health/payment` (também testam a conexão com o banco), `GET /health/auth-verifier`, `GET /health/registration` e `GET /health/fake-provider`.

Usuários de demonstração (senha `eventhub-demo`, em `infra/k8s/secrets/identity.env`): `organizer@eventhub.local` e `staff@eventhub.local`, ambos na organização `00000000-0000-4000-8000-000000000001`.

```bash
GW=http://$(minikube -p eventhub ip):30080
TOKEN=$(curl -s -X POST $GW/auth/login -H 'content-type: application/json' \
  -d '{"email":"organizer@eventhub.local","password":"eventhub-demo"}' | jq -r .accessToken)
curl -s $GW/auth/me -H "authorization: Bearer $TOKEN"
curl -s $GW/whoami -H "authorization: Bearer $TOKEN"   # mostra os X-User-* injetados
```

### Inscrições reais

Eventos possuem capacidade, preço e ocupação inicial. O Registration mantém
snapshots alimentados pelos eventos do Catalog e é a autoridade de vagas.
Inscrever-se em uma atividade inscreve também no evento atomicamente; o inverso
não ocorre. Cancelar a inscrição no evento cancela as atividades e libera vagas.
O Catalog recebe projeções versionadas pelo RabbitMQ (consistência eventual).

Pagamentos de evento e atividade são separados; o Registration ainda não chama
o Payment, portanto inscrições pagas ficam pendentes e expiram em 15 minutos. Reservas
pendentes bloqueiam vagas, mas não entram na contagem de ocupação confirmada.
Organizadores podem definir o total ocupado, nunca inferior às confirmações.

As APIs internas antigas de reserva/liberação no Catalog foram removidas,
assim como os mocks de inscrições e o checkout com aprovação fictícia.
Veja [o fluxo no frontend](FrontEnd/README.md).

Com o gateway acessível em `localhost:8080` (ou `GATEWAY_URL` configurada),
`make smoke-organizer` verifica cadastro, login, gestão e isolamento entre
organizações. O teste cria contas e um evento cancelado que permanecem no banco.

### Pagamentos

O participante não chama o Payment: o Registration chama `POST /payments` direto no Service `payment` e devolve o `checkoutUrl`. Essa rota não existe no gateway, e a NetworkPolicy só deixa pods com `app=registration` e o Traefik chegarem no Payment. O participante paga na página do provedor simulado, em `/provider/checkout/{id}` no gateway. O resultado volta por webhook assinado (`POST /webhooks/provider`, sem JWT) e sai no RabbitMQ como `payment.confirmed`, `payment.declined` ou `payment.refunded`. O contrato completo está em [services/payment/README.md](services/payment/README.md). A chamada ainda não foi ligada no Registration; por enquanto o `make smoke-payment` faz esse papel.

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
services/<serviço>/   código e Dockerfile de cada serviço (projetos independentes: Yarn, uv ou requirements.txt)
infra/helm/           values do Traefik
infra/k8s/            manifests (Kustomize): postgres, rabbitmq, serviços, gateway
scripts/              up, build das imagens, geração de segredos, smoke tests
docs/                 enunciado e diagrama de arquitetura
```

Para adicionar um serviço: crie `services/<nome>/` com Dockerfile, adicione o nome em `scripts/build-images.sh` e nos `rollout restart` do `scripts/up.sh` e do `Makefile`, crie `infra/k8s/<nome>/deployment.yaml` e a rota em `infra/k8s/gateway/routes.yaml`, e inclua o arquivo no `infra/k8s/kustomization.yaml`. Se ele tiver banco, o banco e o usuário já existem (`<nome>`, senha `<NOME>_DB_PASSWORD` no secret `postgres-credentials`).

## Catálogo

Eventos (RF02), programação (RF03) e consulta/busca (RF04), usando FastAPI, SQLAlchemy e o banco `catalog` no PostgreSQL compartilhado. O serviço é incluído em `make up`. A documentação OpenAPI fica em `/catalog/docs` pelo gateway.

**Organizador ou staff** (JWT validado pelo auth-verifier; o Traefik injeta `X-Org-Id` e o serviço verifica a organização do evento):
- `POST /api/v1/events` · `GET /api/v1/events` · `GET|PATCH /api/v1/events/{id}`
- `POST /api/v1/events/{id}/publish` · `POST /api/v1/events/{id}/cancel`
- `POST|GET /api/v1/events/{id}/activities`
- `GET|PATCH|DELETE /api/v1/activities/{id}` · `POST /api/v1/activities/{id}/cancel`

**Público**
- `GET /api/v1/public/events?q=&city=&modality=&starts_from=&starts_until=&page=&size=`
- `GET /api/v1/public/events/{id|slug}`
- `GET /api/v1/public/events/{id|slug}/activities?type=&day=&location=&only_available=`
- `GET /api/v1/public/activities/{id}`

O teste `make smoke-catalog` cria um participante e um evento de teste, valida acesso público e restrições de autenticação e cancela o evento ao final; os registros permanecem no banco. Use `GATEWAY_URL` para escolher outro gateway e `CATALOG_ORGANIZER_EMAIL` / `CATALOG_ORGANIZER_PASSWORD` para alterar as credenciais de demonstração.

Para popular o catálogo, mantenha `make port-forward` em outro terminal e execute `make seed-catalog`. O comando cria três eventos de demonstração publicados com uma atividade cada; os dados e eventos publicados no RabbitMQ permanecem no ambiente. Repetir o comando preserva eventos existentes com os mesmos títulos, inclusive rascunhos. Use `GATEWAY_URL`, `CATALOG_ORGANIZER_EMAIL` e `CATALOG_ORGANIZER_PASSWORD` para configurar o gateway e as credenciais.

### Regras principais
- Evento: DRAFT → PUBLISHED → CANCELLED. Publicar exige descrição e local/URL conforme modalidade.
- Cancelar evento cancela suas atividades em cascata.
- Atividade deve estar dentro do período do evento; `capacity` nulo = ilimitado.
- `registration_status`: OPEN, NOT_OPEN_YET, CLOSED, SOLD_OUT, NOT_REQUIRED, CANCELLED.

### Eventos do catálogo

Cada mutação grava os dados e uma mensagem na tabela `outbox_events` na mesma transação PostgreSQL. O relay usa `FOR UPDATE SKIP LOCKED` e confirmação do broker para publicar no exchange topic `eventhub.events`. Se o broker falhar, as mensagens permanecem pendentes e são reenviadas; a entrega é **pelo menos uma vez**, então consumidores devem deduplicar por `eventId`. A ordem é preservada por entidade; não há garantia de ordem entre entidades diferentes. Leituras e operações rejeitadas não publicam mensagens.

| Entidade | Routing keys |
|---|---|
| Evento | `catalog.event.created`, `catalog.event.updated`, `catalog.event.published`, `catalog.event.cancelled` |
| Atividade | `catalog.activity.created`, `catalog.activity.updated`, `catalog.activity.published`, `catalog.activity.cancelled`, `catalog.activity.deleted` |

O envelope JSON tem `{eventId, type, version, occurredAt, traceparent, payload}`: `version` é `1`, `type` coincide com a routing key e `traceparent` é o header W3C recebido ou `null`. O `payload.event` ou `payload.activity` contém o snapshot com os campos da resposta da API, inclusive o identificador; o payload de atividade também tem `organizationId` e `eventStatus`. O snapshot de exclusão é o estado imediatamente anterior à exclusão. Dados preexistentes não geram eventos retroativos.

Atividades geram `created` mesmo em evento rascunho. Quando um evento é publicado, ele gera `event.published` e cada atividade ativa gera `activity.published`; atividades criadas depois geram `created` e `published`. O cancelamento de evento também gera `activity.cancelled` para cada atividade afetada. A API não tem exclusão de eventos: seu encerramento é representado por `event.cancelled`.

O teste `make test-catalog-events` cria recursos de teste, escuta uma fila temporária privada e usa um schema PostgreSQL temporário para verificar rollback e recuperação de falha simulada do broker. As mensagens de teste também chegam às filas normais com bindings correspondentes; os dados criados pela API permanecem no banco.

### Limitações e testes legados

O catálogo ainda não consome a projeção de vagas do Registration. As antigas rotas de reserva de vagas estão desativadas por padrão e nunca são expostas pelo gateway: o controle de capacidade definitivo pertence ao Registration. Não use essas rotas para integrar os serviços.

O schema é criado no primeiro boot com `create_all`; ainda não há migrações. O deployment usa uma réplica e estratégia `Recreate` para evitar inicializações concorrentes do schema; não aumente as réplicas antes de introduzir migrações.

Para executar o catálogo isoladamente com os testes legados, use `cd services/catalog-service && docker compose up --build` e, em outro terminal, `python3 test_catalog_e2e.py`. Esse Compose habilita explicitamente as rotas legadas de vagas e acessa o serviço sem gateway ou autenticação: use-o somente em desenvolvimento local. O Swagger local fica em `http://localhost:8000/catalog/docs`.
