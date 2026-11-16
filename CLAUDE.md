# EventHub

Trabalho 2 de Arquitetura (Wave 4): projetar e implementar o EventHub, uma plataforma de eventos acadêmicos baseada em microsserviços. Grupo de até 5 pessoas.

- Enunciado completo: `docs/enunciado.docx`
- Diagrama de containers atual: `docs/arquitetura.html`
- Converse em português.

O enunciado pede: relatório de 6 a 10 páginas, de 3 a 5 ADRs, de 4 a 6 serviços implementados em pelo menos 2 tecnologias, um fluxo ponta a ponta envolvendo pelo menos 3 serviços, um teste de concorrência, uma simulação de falha e instruções reprodutíveis de execução (Docker Compose é recomendado, mas não obrigatório; usamos Kubernetes com minikube). A nota prioriza a justificativa: mais serviços, tecnologias ou padrões não aumentam a nota.

## Stack

O grupo trabalha com Python e TypeScript. Não usar Go (no máximo no Notification, se alguém quiser).

- **Orquestração:** Kubernetes local com minikube (perfil `eventhub`, namespace `eventhub`). Manifests em Kustomize (`infra/k8s/`), Traefik via Helm. `make up` sobe tudo, `make smoke` testa pelo gateway. Imagens buildadas com `minikube image build` (o runtime é containerd, `docker-env` não funciona) e `imagePullPolicy: Never`.
- **Gateway:** Traefik v3 (`IngressRoute` + `Middleware` CRDs, rate limit no login, tracing OpenTelemetry depois) + `auth-verifier` em TS via ForwardAuth (valida o JWT pelo JWKS do identity e repassa `X-User-Id`, `X-User-Email`, `X-User-Roles`, `X-Org-Id`). Toda rota passa antes pelo middleware `strip-identity-headers`.
- **Identity:** serviço próprio em TS (não usamos Keycloak, complexidade desnecessária). JWT RS256, papéis `participant` / `organizer` / `staff`, claim `org_id`, JWKS em `/.well-known/jwks.json`. Cadastro público só cria `participant`; organizer e staff de demonstração são criados no boot.
- **Infra:** PostgreSQL 17 (um banco e um usuário por serviço, na mesma instância; `CONNECT` revogado de `PUBLIC`), RabbitMQ 4.1 (topologia em `infra/k8s/rabbitmq/topology.json`), Mailpit, Jaeger (opcional)
- **TS:** Yarn 1, cada serviço é um projeto independente em `services/<nome>/` com o próprio `yarn.lock` e Dockerfile.

## Serviços

| Serviço | Responsabilidade | Tecnologia | Status |
|---|---|---|---|
| Identity | Cadastro, login, emissão do JWT (RF01) | TS / Fastify + pg + jose | feito |
| Auth Verifier | ForwardAuth do Traefik | TS / Fastify + jose | feito |
| Catalog | Eventos, atividades, programação, busca (RF02–04) | Python / FastAPI + SQLAlchemy | feito |
| Registration | Inscrições, vagas, lista de espera, orquestração da saga de pagamento (RF05–06, RN01–04) | TS / NestJS + Prisma + opossum | feito |
| Payment | Cobranças, integração com o provedor, webhook (RF07) | Python / FastAPI + asyncpg + aio-pika | feito |
| Fake Provider | Simula o provedor externo: checkout hospedado, cartão `4242…` aprova e `1111…` recusa (`PROVIDER_MODE=card\|approve\|decline\|timeout\|random`) | Python / FastAPI | feito |
| Notification | E-mails a partir de eventos, enviados ao Mailpit (RF08, RN05) | Python / FastAPI | feito |
| Checkin | Check-in (RF09) | Go + CouchDB | feito |
| Certificates | Certificados após a atividade (RF10, RN06): imagem PNG, código de autenticação, validação pública | Python / FastAPI + SQLAlchemy + Pillow | feito |
| Reports | Projeção CQRS com indicadores (RF11) | Python / FastAPI | feito |

## Comunicação

**HTTP síncrono:**
- usuário → Traefik → serviços
- **Registration → Payment** (`POST /payments`), com circuit breaker `opossum` e timeout de 2 s. É a única chamada síncrona entre serviços.
- Payment → Fake Provider (cria o checkout)
- Fake Provider → **Traefik** → Payment (webhook assinado com HMAC; rota sem o middleware JWT)

**RabbitMQ:** um exchange topic `eventhub.events`, routing key `<serviço>.<entidade>.<fato>`, uma fila quorum `q.<serviço>` por serviço (`x-delivery-limit: 5`), com DLQ `q.<serviço>.dlq` via exchange `eventhub.dlx`. Filas e bindings já existem no broker (declarados em `topology.json`); se um serviço declarar a fila no código, os argumentos precisam ser os mesmos.

| Serviço | Publica | Consome |
|---|---|---|
| Catalog | `catalog.activity.published/updated`, `catalog.event.cancelled` | `registration.seats.changed` |
| Registration | `registration.confirmed/cancelled/expired/declined/waitlisted/promoted/updated/seats.changed/refund_requested/catalog.requested/payment.requested` | `catalog.activity.*`, `catalog.event.*`, `catalog.registration.*`, `payment.confirmed/declined`, `attendance.checked_in` |
| Payment | `payment.confirmed/declined/refunded` | `registration.expired/cancelled/declined/refund_requested` |
| Notification | — | `registration.*`, `payment.*`, `catalog.event.cancelled`, `certificate.issued` |
| Checkin | `attendance.checked_in` | `registration.confirmed/cancelled` |
| Certificates | `certificate.issued` | `attendance.checked_in`, `catalog.activity.*`, `catalog.event.*`, `registration.confirmed/cancelled` |
| Reports | — | `#` |

Envelope dos eventos: `{ eventId, type, version, occurredAt, traceparent, payload }`. Quem consome deduplica pelo `eventId` (tabela `processed_events`). Eventos `registration.*` levam `registrationId`; valores em dinheiro vão sempre em centavos (`amountCents`). `registration.payment.requested` é um fato (a cobrança já existe no Payment, com `checkoutUrl`), não um pedido ao Payment.

## Decisões principais

- **A capacidade fica no Registration.** Ele mantém um `activity_snapshot` (cópia local das atividades, alimentada pelos eventos do Catalog) e reserva a vaga com um update atômico na mesma transação do insert da inscrição:
  `UPDATE activity_snapshot SET reserved = reserved + 1 WHERE activity_id = ? AND reserved < capacity`
  O número de vagas exibido pelo Catalog é só uma projeção (consistência eventual). Nunca guardar contadores ou locks em memória: precisa funcionar com várias réplicas.
- **Saga orquestrada pelo Registration.** O usuário chama só o Registration. Atividade paga: `PENDING_PAYMENT` (TTL de 15 min) → o Registration chama o Payment → o `checkoutUrl` volta na resposta. O resultado chega pelo broker e a inscrição vira `CONFIRMED` ou `PAYMENT_FAILED`. Um job expira as reservas vencidas (`EXPIRED`). Payment fora do ar ou circuit breaker aberto: a vaga é liberada e a resposta é 503. Pagamento que chega depois da expiração: confirma se ainda houver vaga, senão publica `refund_requested`.
- **Transactional Outbox** no Registration, no Payment e no Catalog. O relay e o job de expiração usam `FOR UPDATE SKIP LOCKED`.
- **Idempotência:** `Idempotency-Key` em `POST /registrations`; pagamento único por `registration_id`; índice único parcial em `(activity_id, user_id)` para inscrições ativas.
- **Segurança:** só o Traefik expõe porta. NetworkPolicies (o kindnet do minikube aplica): o Fake Provider só recebe do Payment e do Traefik e só sai para o Traefik (e DNS); o Payment só recebe do Traefik e de pods `app=registration`. Segredos ficam no `.env` (fora do git); o repositório tem `.env.example`. Autorização fina em cada serviço (RN07: `X-Org-Id` igual ao `org_id` do evento). Não há autenticação entre serviços no protótipo (recorte assumido).
- **Erros:** `application/problem+json`. Todos os serviços têm `GET /health` e OpenAPI.
- **Contrato do Payment** (detalhes em `services/payment/README.md`): `POST /payments` com `{ registrationId, userId, amountCents, currency?, activityId?, eventId?, orgId?, description?, expiresAt? }` → `201` com `checkoutUrl` (`200` em retry, `503` com o provedor fora). Valores em centavos e status em maiúsculas (`PENDING`, `CONFIRMED`, `DECLINED`, `EXPIRED`, `CANCELLED`, `REFUND_PENDING`, `REFUNDED`). `payment.confirmed` traz `late: true` quando o pagamento chega depois da expiração. `registration.cancelled` de uma inscrição paga gera estorno. O Payment não tem rota pública de escrita; no gateway só expõe `GET /payments*` (JWT) e `POST /webhooks/provider` (HMAC). O Fake Provider guarda estado em memória (1 réplica, `Recreate`).

## ADRs planejados

1. Controle de capacidade dentro do Registration
2. Saga orquestrada para o pagamento (alternativas descartadas: coreografia, 2PC, usuário chamando o Payment direto)
3. RabbitMQ + Transactional Outbox para a comunicação assíncrona
4. Traefik + ForwardAuth + identity próprio com JWT RS256 (alternativa descartada: Keycloak)
5. Python + TypeScript: qual serviço em qual linguagem e por quê

## Validação (Parte III)

- Concorrência: 200 requisições para 50 vagas, com `kubectl -n eventhub scale deployment/registration --replicas=3`. O resultado precisa ser exatamente 50 reservas.
- Falhas: `docker compose stop notification` durante inscrições (os e-mails chegam depois); `PROVIDER_MODE=decline` e `timeout`.
- Integração TS ↔ Python: Registration → Payment e os eventos de Payment para Registration.
- Trace de uma inscrição no Jaeger.

## Estado atual

Infra no minikube pronta: Traefik, identity, auth-verifier, PostgreSQL e RabbitMQ. Catalog, Registration, Payment, Fake Provider, Checkin, Certificates, Reports e Notification implementados e no minikube. O Registration chama `POST /payments` (circuit breaker) e consome `payment.confirmed/declined`; o Payment consome `registration.expired/cancelled/declined/refund_requested` (`make smoke-payment` testa só o Payment fazendo o papel do Registration; `make smoke-registration` testa a saga completa pelo checkout do Fake Provider). Certificates: ver `services/certificates/README.md`; o critério de presença usa `attendance.checked_in`. O diagrama em `docs/arquitetura.html` ainda mostra Keycloak.
