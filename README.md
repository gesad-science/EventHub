# EventHub

Plataforma de eventos acadêmicos em microsserviços (Trabalho 2 de Arquitetura). Roda num Kubernetes local com minikube.

## Pré-requisitos

- Docker
- [minikube](https://minikube.sigs.k8s.io/docs/start/), `kubectl` e `helm`
- Node 22+ (necessário para `make up`, os smoke tests e o desenvolvimento dos serviços TS fora do cluster)
- Yarn 1 (para desenvolver os serviços TS fora do cluster)
- Python 3 (para os testes do catálogo)
- [uv](https://docs.astral.sh/uv/) (para o `make test` e para desenvolver o Payment e o provedor simulado fora do cluster)
- `openssl`

O cluster usa 4 CPUs e 4 GB de RAM (`scripts/up.sh`).

## Subir tudo

```bash
make up       # cria o cluster, gera os segredos, instala o Traefik, builda imagens e aplica manifests
# em outro terminal, mantenha o provedor externo rodando:
make fake-provider
# no terminal original:
make smoke    # teste ponta a ponta pelo gateway (auth, catálogo e fluxo de pagamento)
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
| `make test-catalog-cqrs` | verifica isolamento dos modelos de comandos e consultas e atualização das projeções |
| `make seed-catalog` | cria eventos publicados de demonstração pelo gateway |
| `make smoke-registration` | valida 200 requisições para 50 vagas, confirmação assíncrona, FIFO, cascata, expiração e o fluxo pago com o Payment real (aprovação, recusa, estorno e Payment fora do ar) |
| `make test-registration` | testes unitários do protocolo de confirmação, pagamentos, circuit breaker e fila |
| `make test-circuit-breaker` | demonstra o ciclo fechado → aberto → meio aberto → fechado com HTTP local e compensação da reserva |
| `make smoke-checkin` | presença real em evento e atividade, três réplicas, duplicatas, recusas, recuperação e certificado RF10 |
| `make test-catalog-checkin` | regras de período exato, cancelamento e correlação do check-in |
| `make test-checkin` | testes Go com race detector e vet em container, sem Go no host |
| `make smoke-certificates` | emite, baixa e valida um certificado pelo gateway (evento real no Catalog, check-in simulado) |
| `make test-certificates` | testes unitários e com PostgreSQL do serviço de certificados, dentro do pod |
| `make test-reports` | projeções, indicadores, reembolsos, datas UTC e autorização com PostgreSQL isolado |
| `make smoke-reports` | dashboard real de eventos, inscrições e presença, pagamentos/reembolsos pelo contrato, isolamento e persistência |
| `make test-notification` | inbox, e-mails, deduplicação, histórico e retry SMTP com PostgreSQL isolado |
| `make smoke-notification` | e-mails reais no Mailpit e recuperação após parar Notification/SMTP |
| `make mailpit-ui` | caixa de e-mails local em http://localhost:8025 |
| `make test-registration-snapshots` | verifica snapshots, capacidade e FIFO entre destinos; limpa os dados próprios do teste |
| `make status` | pods, services e rotas |
| `make logs s=identity` | logs de um serviço |
| `make dashboard` | dashboard do Traefik em http://localhost:9000/dashboard/ |
| `make rabbitmq-ui` | management do RabbitMQ em http://localhost:15672 |
| `make psql` | psql como superusuário |
| `make db-bootstrap` | cria os bancos/usuários que faltarem (ao adicionar um serviço) |
| `make smoke-payment` | Payment, inscrição paga/gratuita e resultados aprovado/recusado via Fake Provider externo |
| `make fake-provider` | inicia o Fake Provider fora do cluster, acessível pelo Payment e pelo gateway |
| `make test` | testes unitários (os do Payment com banco rodam se `TEST_COUCHDB_URL` estiver definido) |
| `make test-payment` | concorrência, webhooks, outbox, migração e saga em bancos CouchDB temporários |
| `make migrate-payment-couchdb` | migra o histórico PostgreSQL do Payment, pausando Payment/Registration e preservando a origem |
| `make down` / `make destroy` | para o cluster / apaga o cluster e os dados |

Para o **E2E com navegador e serviços reais**, use no VS Code a tarefa
**EventHub: E2E circuit breaker (interrompe Payment)**. Ela pausa Payment,
verifica falhas e liberação das vagas pela UI, restaura o serviço e conclui
um pagamento pelo Fake Provider. Pré-requisitos, autorização e recuperação estão
no [guia Playwright do frontend](FrontEnd/README.md#e2e-do-circuit-breaker-no-vs-code).

Para a validação de concorrência, escale Registration para três réplicas antes
de `make smoke-registration`. Esse teste também pausa temporariamente o Catalog
e o Payment e restaura as réplicas para verificar a recuperação; não o execute
enquanto outras pessoas estiverem usando o ambiente. Os cenários pagos exigem
Payment implantado e `make fake-provider` em execução fora do cluster.
`make smoke-registration` falha explicitamente se Payment estiver indisponível,
em vez de pular os testes pagos.
Contas e eventos cancelados de teste permanecem no banco; a fila observadora é
exclusiva e removida ao final.

Os segredos ficam em `infra/k8s/secrets/` (gerados por `scripts/gen-secrets.sh`, fora do git; o repositório só tem os `.example`). As credenciais do RabbitMQ estão em `infra/k8s/secrets/rabbitmq.env`.

## O que já está rodando

```
cliente ──► Traefik (NodePort 30080)
              │  strip-identity-headers ─► jwt-auth (ForwardAuth) ──► auth-verifier ──JWKS──► identity
              ▼
          identity / catalog-service / registration / payment / checkin / certificates / reports / whoami
          fake-provider (processo externo no host, acessado por ExternalName)
          RabbitMQ ──► notification ──SMTP──► Mailpit (e-mails locais)

registration ──POST /payments (interno, circuit breaker)──► payment ──API──► fake-provider (host) ──webhook HMAC──► Traefik ──► payment

PostgreSQL: um banco e um usuário por serviço (identity, catalog, registration, certificates, reports, notification)
RabbitMQ:   exchange topic eventhub.events + DLX eventhub.dlx, uma fila quorum por serviço com DLQ
CouchDB:    duas instâncias exclusivas: Checkin (presenças) e Payment (cobranças), sem porta externa
```

| Componente | Tecnologia | Papel |
|---|---|---|
| Traefik | Helm chart `traefik/traefik` 42.1.2 (Traefik v3.7) | único ponto de entrada; roteia por `IngressRoute`, rate limit no login |
| identity | TS / Fastify + `pg` + `jose` | cadastro, login, emissão do JWT RS256, JWKS público |
| auth-verifier | TS / Fastify + `jose` | ForwardAuth: valida o JWT e devolve `X-User-Id`, `X-User-Email`, `X-User-Roles`, `X-Org-Id` |
| catalog-service | Python / FastAPI + SQLAlchemy | eventos, atividades e consulta pública |
| registration | TS / NestJS + Prisma | inscrições em eventos e atividades, capacidade, FIFO, confirmação assíncrona, cobrança no Payment (HTTP com circuit breaker), cancelamento, outbox e expiração |
| payment | Python / FastAPI + CouchDB + `aio-pika` | cobranças (RF07): checkout, webhook, inbox/outbox no agregado, CAS e leases persistentes; detalhes em [services/payment](services/payment/README.md) |
| fake-provider | Python / FastAPI | provedor de pagamento simulado (sistema externo): checkout hospedado, cartões de teste e webhook assinado |
| checkin | Go + CouchDB | participantes inscritos, validação assíncrona e presenças documentais sem duplicatas |
| certificates | Python / FastAPI | emissão com inscrição e presença, PNG e validação pública |
| reports | Python / FastAPI + PostgreSQL | projeção CQRS de inscrições, pagamentos, vagas e comparecimento por organização (RF11) |
| notification | Python / FastAPI + PostgreSQL + SMTP | e-mails de inscrições, pagamentos, presença, certificados e cancelamento; inbox e retry persistente (RF08/RN05) |
| Mailpit | SMTP + SQLite em PVC | captura e-mails locais sem enviar para a internet; inspeção por `make mailpit-ui` |
| whoami | `traefik/whoami` | eco de headers, só para demonstrar o gateway |
| PostgreSQL 17 | StatefulSet | database per service |
| RabbitMQ 4.1 | StatefulSet | broker, topologia declarada em `infra/k8s/rabbitmq/topology.json` |
| CouchDB 3.4 | dois StatefulSets | instâncias independentes do Checkin e Payment, CAS por `_rev`, credenciais e PVCs próprios |

Em clusters com o Payment PostgreSQL antigo, execute `make migrate-payment-couchdb`
**antes** de `make up/build/deploy`; veja o [procedimento e recuperação](services/payment/README.md#migrar-o-histórico-postgresql).
A origem legada não é excluída. A tela **Pagamentos** usa o endpoint real do Payment
e atualiza cobranças e estornos a cada 5 segundos.

### Autenticação

- `POST /auth/register` `{ email, name, password }` cria um **participant**.
- `POST /auth/register/organizer` `{ email, name, password, organizationName }`
  cria um **organizer** e uma nova organização atomicamente. Não permite escolher
  organização existente nem exige aprovação neste protótipo.
- `POST /auth/login` `{ email, password }` devolve `{ accessToken, tokenType, expiresIn }` (1 h).
- `GET /auth/me` (protegida) devolve o usuário do token.
- `GET /.well-known/jwks.json` publica a chave pública.
- `GET /auth/docs` abre o OpenAPI do identity.

### Inscrições reais

Eventos possuem capacidade, preço e ocupação inicial. O Registration mantém
snapshots alimentados pelos eventos do Catalog e é a autoridade de vagas.
Inscrever-se em uma atividade inscreve também no evento atomicamente; o inverso
não ocorre. Cancelar a inscrição no evento cancela as atividades e libera vagas.
O Catalog recebe projeções versionadas pelo RabbitMQ (consistência eventual).
`POST /api/v1/registrations` retorna **202**. Inscrições gratuitas começam em
`pending_catalog`: Registration publica `registration.catalog.requested`,
Catalog valida o destino, aplica a projeção e responde com
`catalog.registration.accepted` ou `catalog.registration.rejected`. Somente
a resposta aceita e correlacionada confirma a inscrição. Atividades aguardam
a confirmação do evento pai. Repetir uma chave idempotente retorna o estado atual.

Pagamentos de evento e atividade são separados: cada inscrição paga tem a sua
cobrança no Payment e o seu `checkoutUrl`. Reservas pendentes expiram em 15
minutos e bloqueiam vagas **somente no Registration**: antes da aprovação,
nenhum pedido da inscrição paga é enviado ao Catalog. A disponibilidade pública
pode, portanto, mostrar vagas já reservadas; não garante aceitação de uma inscrição.
Organizadores podem definir o total ocupado, nunca inferior às confirmações
ou aos pedidos já autorizados em `pending_catalog`.

Eventos e atividades aceitam `waitlist_enabled` (padrão `false`). Sem vaga,
destinos habilitados recebem inscrições `waitlisted`, sem reserva nem cobrança.
A fila FIFO é persistida por destino. Ao liberar vaga, um worker com
`FOR UPDATE SKIP LOCKED` promove automaticamente o primeiro elegível, sem
permitir ultrapassagem no mesmo destino. A promoção paga inicia a cobrança
somente então. Uma atividade em espera não cria inscrição no evento até a promoção.
Cancelamento pelo participante é permitido antes do início do destino;
cancelamento do evento pela organização sempre cancela as inscrições associadas.

### Pagamentos e confirmação

Inscrição paga (preço maior que zero):

1. O Registration reserva a vaga (`pending_payment`, prazo de 15 minutos) e fecha a transação.
2. Fora da transação, chama `POST /payments` no Service `payment` (contrato em
   `services/payment/README.md`): valor em centavos (`amountCents`), `expiresAt`
   igual ao prazo da reserva e `traceparent` repassado. Timeout de 2 s e circuit
   breaker (`opossum`). O lock do evento não fica preso durante a chamada.
3. A resposta (**202**) traz o `checkoutUrl`, e o participante paga na página do
   provedor. `GET /api/v1/registrations/{id}` devolve o mesmo `checkoutUrl`
   enquanto a inscrição estiver em `pending_payment`.
4. O resultado chega pelo RabbitMQ: `payment.confirmed` move a inscrição para
   `pending_catalog` (segue a confirmação pelo Catalog); `payment.declined` libera
   a vaga (`declined`) e encerra as dependentes.

Falhas:

- **Payment fora do ar, lento, com 5xx ou breaker aberto:** a requisição responde
  **503**. As inscrições criadas por ela viram `declined`, a vaga é liberada e a
  `Idempotency-Key` é esquecida: repetir a mesma requisição tenta de novo. Uma
  recusa 4xx do Payment responde **502**, com a mesma compensação. O estado do
  breaker aparece em `GET /health` do Registration (`paymentBreaker`).
- **Promoção paga da lista de espera** (ou cobrança não criada por queda do
  processo): um worker com `FOR UPDATE SKIP LOCKED` cria a cobrança e grava o
  `checkoutUrl`, que aparece em "Minhas inscrições" e no e-mail do Notification.
  Sem Payment, a reserva expira.
- **Expiração, cancelamento e recusa:** `registration.expired`, `registration.cancelled`
  e `registration.declined` fazem o Payment cancelar o checkout; `registration.cancelled`
  e `registration.refund_requested` estornam o que já foi pago.

Configuração: `PAYMENT_URL` (padrão `http://payment`), `PAYMENT_TIMEOUT_MS`
(2000), `PAYMENT_BREAKER_VOLUME` (5) e `PAYMENT_BREAKER_RESET_MS` (10000).

Para demonstrar o circuit breaker sem interromper o cluster:

```bash
make test-circuit-breaker
```

O teste usa o `PaymentClient` e o `CheckoutService` reais do Registration contra
um servidor HTTP local controlado que representa o Payment. Cinco respostas
503 abrem o circuito; a chamada seguinte falha sem enviar HTTP, mesmo após a
recuperação do servidor. Após o reset, uma sondagem fecha o circuito e as chamadas
voltam a funcionar. Uma sondagem que ainda recebe 503 reabre o circuito.
Os logs mostram as transições e os testes conferem o número de chamadas recebidas,
o erro 503 do Registration e a compensação das reservas. Também cobrem timeout
e recusas 4xx que não devem abrir o circuito.

Somente nesse teste o reset é reduzido para 300 ms (produção: 10 s). Repositório
e reservas são dublês em memória: o teste verifica a chamada de compensação,
não altera dados reais nem depende de Kubernetes, banco, RabbitMQ ou Fake Provider.

Todos os eventos usam `{eventId, type, version: 1, occurredAt, traceparent, payload}`:

| Routing key | Payload |
|---|---|
| `registration.payment.requested` | `registrationId`, `participantId`, `eventId`, `targetId`, `activityId`, `kind`, `paymentId`, `checkoutUrl`, `amountCents`, `currency`, `expiresAt`. Fato publicado depois de a cobrança existir no Payment (requisição ou worker); consumido por Notification (e-mail com o link) e Reports (pagamento pendente) |
| `registration.confirmed` / `.cancelled` / `.expired` / `.declined` / `.waitlisted` / `.promoted` | inscrição + `registrationId`, `status` |
| `payment.confirmed` / `payment.declined` (Payment) | `paymentId`, `registrationId`, `userId`, `activityId`, `eventId`, `orgId`, `amountCents`, `currency`, `status`; `confirmedAt` e `late` ou `reason` |
| `registration.catalog.requested` | `registrationId`, `participantId`, `targetId`, `kind`, `eventId`, `capacity`, `occupied`, `reserved`, `revision` |
| `catalog.registration.accepted` / `.rejected` | `registrationId`, `requestId` (eventId do pedido), `reason` |
| `registration.refund_requested` | `registrationId`, `paymentId`, `reason` |

A aprovação transfere a reserva para `pending_catalog`; não confirma diretamente.
A negação libera vagas e encerra dependentes. Reservas e pedidos ao Catalog expiram
em 15 minutos. Pagamento aprovado após expiração tenta recuperar a vaga
atomicamente, respeitando a fila, as regras atuais e a inscrição no evento pai;
se conseguir, aguarda novamente a confirmação do Catalog. Sem vaga, com outra
inscrição ativa ou destino indisponível, solicita reembolso. Inscrições canceladas
não são reativadas. Pagamentos adicionais e cancelamentos de inscrições já pagas
também solicitam reembolso.
Consumidores deduplicam `eventId`; resultados de pagamento deduplicam `paymentId`.

O `make smoke-registration` paga pelo checkout do Fake Provider (`4242…` aprova,
`1111…` recusa). Só as corridas de pagamento tardio (pagar depois de cancelar ou
expirar), que o provedor não reproduz de forma determinística, são simuladas
publicando `payment.confirmed` com `late: true` no formato do Payment.

As APIs internas antigas de reserva/liberação no Catalog foram removidas,
assim como os mocks de inscrições e o checkout com aprovação fictícia.
Veja [o fluxo no frontend](FrontEnd/README.md).

Com o gateway acessível em `localhost:8080` (ou `GATEWAY_URL` configurada),
`make smoke-organizer` verifica cadastro, login, gestão e isolamento entre
organizações. O teste cria contas e um evento cancelado que permanecem no banco.

Health checks pelo gateway (sem token): `GET /health/identity`, `GET /health/catalog`,
`GET /health/payment`, `GET /health/checkin`, `GET /health/certificates`, `GET /health/reports`
e `GET /health/notification` (também testam dependências, como o banco), `GET /health/auth-verifier`,
`GET /health/registration` e `GET /health/fake-provider`.

Usuários de demonstração (senha `eventhub-demo`, em `infra/k8s/secrets/identity.env`): `organizer@eventhub.local` e `staff@eventhub.local`, ambos na organização `00000000-0000-4000-8000-000000000001`.

```bash
GW=http://$(minikube -p eventhub ip):30080
TOKEN=$(curl -s -X POST $GW/auth/login -H 'content-type: application/json' \
  -d '{"email":"organizer@eventhub.local","password":"eventhub-demo"}' | jq -r .accessToken)
curl -s $GW/auth/me -H "authorization: Bearer $TOKEN"
curl -s $GW/whoami -H "authorization: Bearer $TOKEN"   # mostra os X-User-* injetados
```

### Payment e provedor simulado

O participante não chama o Payment: o Registration chama `POST /payments` direto no Service `payment` e devolve o `checkoutUrl`. Essa rota não existe no gateway, e a NetworkPolicy só deixa pods com `app=registration` e o Traefik chegarem no Payment. O Fake Provider roda no host, fora do cluster: o Payment o acessa via Service `ExternalName` e Traefik encaminha a página `/provider/checkout/{id}` para esse processo. O resultado volta por webhook assinado (`POST /webhooks/provider`, sem JWT) e sai no RabbitMQ como `payment.confirmed`, `payment.declined` ou `payment.refunded`. O contrato completo está em [services/payment/README.md](services/payment/README.md). Após `make up`, execute `make fake-provider` em outro terminal; `make smoke-payment` testa também inscrições gratuitas, aprovadas e recusadas pelo fluxo real de Registration.

| Cartão de teste | Resultado |
|---|---|
| `4242 4242 4242 4242` | aprovado |
| `1111 1111 1111 1111` | recusado (`card_declined`) |
| outro | erro de validação; o checkout continua aberto |

Pelo gateway, com o token de quem é dono da cobrança: `GET /payments?registrationId=...` e `GET /payments/{id}`. O OpenAPI fica em `/payments/docs`. `make fake-provider` configura automaticamente o checkout e o webhook para o NodePort do minikube. Para usar um gateway diferente, configure `GATEWAY_URL` ao iniciar o provedor.

Simulação de falhas (o `make deploy` volta tudo ao normal):

```bash
PROVIDER_MODE=decline make fake-provider       # recusa qualquer cartão
PROVIDER_MODE=timeout make fake-provider       # aceita e não envia webhook: a reserva expira
PROVIDER_LATENCY_MS=3000 make fake-provider    # provedor lento: POST /payments dá 503 em ~1,5 s
# Ctrl+C no terminal do Fake Provider simula indisponibilidade
kubectl -n eventhub scale statefulset/rabbitmq --replicas=0                   # broker fora: pagamentos seguem, eventos ficam no outbox
```

### Como proteger a rota de um serviço novo

Na `IngressRoute` do serviço, use os middlewares `strip-identity-headers` e depois `jwt-auth` (ou `jwt-auth-organizer`, que exige `organizer` ou `staff`). O serviço lê a identidade dos headers `X-User-*` e faz a autorização fina (por exemplo, RN07: `X-Org-Id` igual ao `org_id` do evento). Para outra combinação de papéis, crie um middleware com `address: http://auth-verifier.eventhub.svc.cluster.local/verify?roles=<papel1>,<papel2>`.

O `strip-identity-headers` precisa vir antes: ele apaga headers `X-User-*` mandados pelo cliente, que senão chegariam ao serviço quando o token não tem aquele claim.

O CNI do minikube (kindnet) aplica NetworkPolicy. O Payment tem policy em `infra/k8s/payment/networkpolicy.yaml`; o Fake Provider, executado no host, não tem policy de pod. Um serviço novo que precise chamar o Payment direto tem que entrar no `from` da policy `payment`.

## Estrutura

```
services/<serviço>/   código e Dockerfile de cada serviço (projetos independentes: Yarn, uv ou requirements.txt)
infra/helm/           values do Traefik
infra/k8s/            manifests (Kustomize): postgres, rabbitmq, serviços, gateway
scripts/              up, build das imagens, geração de segredos, smoke tests
docs/                 enunciado e diagrama de arquitetura
```

Para adicionar um serviço: crie `services/<nome>/` com Dockerfile, adicione o nome em `scripts/build-images.sh` e nos `rollout restart` do `scripts/up.sh` e do `Makefile`, crie `infra/k8s/<nome>/deployment.yaml` e a rota em `infra/k8s/gateway/routes.yaml`, e inclua o arquivo no `infra/k8s/kustomization.yaml`. Para banco próprio, inclua o nome em `SERVICE_DATABASES` do PostgreSQL e a chave `<NOME>_DB_PASSWORD` no gerador de segredos e no exemplo. `make up` cria o banco/usuário e preserva os segredos existentes.

## E-mails de notificação

O [Notification](services/notification/README.md) envia e-mails pelo Mailpit local,
alimentado pelo RabbitMQ. Inscrições, pagamentos, check-in, certificados e cancelamento
de evento são notificados com dados reais; o histórico anterior à primeira implantação
é somente projetado, sem disparar e-mails antigos. Inbox e fila de envio são persistentes,
com deduplicação e backoff SMTP. O serviço não acessa bancos alheios e não expõe uma API
para enviar mensagens arbitrárias. A inbox web do frontend permanece uma demonstração.

Use `make mailpit-ui` para abrir a caixa em http://localhost:8025.
`make smoke-notification` interrompe temporariamente Notification e Mailpit para
verificar recuperação: combine a execução em ambientes compartilhados.
Health: `/health/notification`; Swagger: `/notification/docs`.

## Certificados

Detalhes em [`services/certificates/README.md`](services/certificates/README.md). OpenAPI em `/certificates/docs`.

- `POST /api/v1/certificates` (organizer/staff) `{ participantId, targetId }`: emite o certificado
  e gera a imagem PNG com o nome e um código de autenticação (`EH-XXXX-XXXX-XXXX`). Repetir devolve o mesmo certificado.
- `GET /api/v1/certificates/targets` e `/targets/{targetId}/participants`: destinos da organização e participantes com inscrição confirmada e presença nesse destino.
- `GET /api/v1/certificates/me`, `/managed`, `/{id}` e `/{id}/image`: consultas do participante e da organização.
- `DELETE /api/v1/certificates/{id}`: organizer/staff da organização remove o certificado,
  invalida seu código e libera nova emissão com outro ID e código, mantendo inscrição e presença.
- `GET /api/v1/public/certificates/validate/{code}` (público): `{ "valid": true | false }`.

Emissão: exige inscrição confirmada, evento publicado e presença registrada
(`attendance.checked_in`, publicado pelo Checkin). O deployment usa
`ELIGIBILITY_MODE=attendance`: inscrição confirmada não substitui presença no
fluxo RF10. O modo `registration` é apenas uma alternativa de demonstração e
não deve ser habilitado para validar a regra de presença.
A emissão é permitida antes do término do evento/atividade, por decisão funcional;
o término não é mais uma condição de elegibilidade.
RN07: organizador só emite e lê certificados da própria organização.
O serviço mantém projeções locais de destinos, inscrições, presenças e perfis do Identity
(`identity.user.updated`), sem acessar bancos de outros serviços, e publica `certificate.issued` via outbox.

Na interface do organizador, use **Certificados → Emitir certificado** e selecione
o evento, opcionalmente uma atividade, e o participante pelo nome/e-mail. Não é necessário
digitar IDs; o backend obtém o nome do Identity. As listas de inscritos também oferecem
o botão **Certificado** por participante. Inelegibilidade mostra os motivos na tela.
O participante consulta e baixa o PNG em **Meus certificados**.

Num cluster que já existia, `make up` cria o banco `certificates` (a senha nova é acrescentada a
`infra/k8s/secrets/postgres.env` pelo `gen-secrets.sh`), o deployment e as rotas do gateway.
Atualizar apenas o frontend sem aplicar a infraestrutura deixa essas rotas em 404.
Depois de `make up`, `GET /health/certificates` deve retornar 200. Execute
`make test-certificates` para testar regras e PostgreSQL, e `make smoke-certificates`
para testar emissão antes do término, recusa por falta de presença, PNG e validação pelo
gateway. O smoke simula somente o check-in do participante criado pelo próprio teste;
não implementa Checkin nem altera presenças de outros participantes.

## Check-in

Em **Gestão de eventos → Inscritos**, o organizador vê nome, e-mail, inscrição
e presença de cada participante. A lista de atividades tem seu próprio botão
**Inscritos e check-in**. Evento e atividade têm presenças independentes.
Somente inscrições `confirmed` permitem check-in; inscrições pendentes e em
espera aparecem na lista, mas não permitem registrar presença.

O botão chama o serviço Go, que persiste o pedido e publica
`checkin.attendance.requested`. O Catalog valida organização, destino publicado
e não cancelado, e o intervalo exato **início inclusivo, término exclusivo**,
tanto na solicitação quanto no processamento. Para atividade, valida também
o evento pai. Responde `catalog.checkin.accepted` ou `.rejected`, com
`requestId` correlacionado e motivo legível. A interface mostra **Validando**
até a resposta; recusas aparecem na linha e podem ser tentadas novamente.

O Checkin revalida o estado da inscrição e grava presença + evento
`attendance.checked_in` atomicamente no mesmo documento CouchDB. CAS por `_rev`
impede duplicatas entre réplicas; o relay só remove o outbox depois do
publisher confirm. Retransmissões preservam `eventId`. Cancelamento durante a
validação impede confirmação; uma presença histórica já confirmada é preservada.
Pedidos sem resposta podem ser reenviados após 30 segundos, sem confirmar por timeout.

As listas são projeções locais alimentadas pelo broker: `identity.user.updated`
fornece nome/e-mail, `registration.updated` todos os estados da inscrição, e
`catalog.event.*` / `catalog.activity.*` os destinos e organizações.
Identity e Registration usam outbox transacional e republicam snapshots no boot
para inicializar um consumidor novo. Não há consultas aos bancos de outros serviços.
A ausência temporária de perfil/destino é informada explicitamente, sem dados fictícios.

Swagger: `/checkin/docs`. Rotas `/api/v1/checkins/...` passam por
`strip-identity-headers` + ForwardAuth `jwt-auth-organizer`, com autorização
adicional da organização no serviço. CouchDB usa credenciais geradas em
`infra/k8s/secrets/checkin.env`, `_security` no banco e nenhum acesso externo.
Detalhes de desenvolvimento em [services/checkin/README.md](services/checkin/README.md).

`make test-catalog-checkin` testa limites temporais, estados e correlação.
`make smoke-checkin` testa o fluxo real até RF10, sem simular presença, com
24 cliques simultâneos por destino em três réplicas, com leitura do documento
CouchDB. Pausa temporariamente o Catalog, reinicia o Checkin para verificar
persistência e restaura as contagens originais de réplicas; execute em uma janela
sem outros usuários. Contas, presenças e certificado de teste permanecem;
os eventos são cancelados e a fila observadora é removida ao final.

## Catálogo

Eventos (RF02), programação (RF03) e consulta/busca (RF04), usando FastAPI, SQLAlchemy e o banco `catalog` no PostgreSQL compartilhado. O serviço é incluído em `make up`. A documentação OpenAPI fica em `/catalog/docs` pelo gateway.

CQRS separa as tabelas de comandos (`public`) das tabelas de consulta
(`catalog_read`, no mesmo banco). Rotas públicas consultam apenas o modelo de
leitura; CRUD autenticado usa o modelo de comandos. Eventos CRUD publicados pelo
outbox atualizam a leitura pelo RabbitMQ; projeções de vagas também a atualizam.
No startup é feito backfill. Após criar, publicar ou editar, aguarde a convergência
antes de consultar a visão pública.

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

O Catalog consome projeções de vagas e pedidos de inscrição do Registration,
atualiza o modelo CQRS e responde pelo broker. As antigas rotas de
reserva/liberação foram removidas: o controle de capacidade pertence exclusivamente
ao Registration.

O schema é criado no primeiro boot com `create_all`; ainda não há migrações. O deployment usa uma réplica e estratégia `Recreate` para evitar inicializações concorrentes do schema; não aumente as réplicas antes de introduzir migrações.

Para executar o catálogo isoladamente com os testes legados, use `cd services/catalog-service && docker compose up --build` e, em outro terminal, `python3 test_catalog_e2e.py`. Esse Compose habilita explicitamente as rotas legadas de vagas e acessa o serviço sem gateway ou autenticação: use-o somente em desenvolvimento local. O Swagger local fica em `http://localhost:8000/catalog/docs`.
