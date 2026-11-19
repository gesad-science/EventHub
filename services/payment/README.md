# Payment

Cobranças de eventos e atividades pagas (RF07). Python 3.13, FastAPI, CouchDB via
httpx e aio-pika. O provedor é simulado pelo [fake-provider](../fake-provider).
O `asyncpg` é usado somente pelo importador offline do banco PostgreSQL legado.

## Fluxo

```
Registration ──POST /payments (interno, timeout 2 s)──► Payment ──POST /v1/checkouts──► fake-provider
     ▲                                                   │  ▲
     │ payment.confirmed / declined / refunded           │  │ webhook assinado (HMAC), via Traefik
     └──────────────── RabbitMQ (outbox) ◄───────────────┘  │
                                                            │
participante ──navegador──► Traefik ──► /provider/checkout/{id} (cartão 4242 aprova, 1111 recusa)
```

1. O Registration reserva a vaga (`PENDING_PAYMENT`) e chama `POST /payments`. A resposta traz o `checkoutUrl`.
2. O participante abre o `checkoutUrl` e digita o cartão na página do provedor. O EventHub nunca recebe o número do cartão; guarda só os 4 últimos dígitos que vêm no webhook.
3. O provedor manda o webhook para o Traefik (`POST /webhooks/provider`). O Payment confere a assinatura e salva estado, inbox e outbox na mesma revisão do documento CouchDB.
4. O relay do outbox publica `payment.confirmed` ou `payment.declined` no `eventhub.events`. O Registration confirma a inscrição ou libera a vaga.

## API

| Método e rota | Quem chama | O que faz |
|---|---|---|
| `POST /payments` | Registration, direto no Service `payment` (sem rota no gateway; a NetworkPolicy só aceita pods `app=registration` e o Traefik) | cria a cobrança e o checkout. É idempotente por `registrationId` |
| `GET /payments/{id}` | usuário, via gateway (JWT) | consulta uma cobrança |
| `GET /payments?registrationId=&status=&limit=&offset=` | usuário, via gateway (JWT) | lista as cobranças visíveis |
| `POST /webhooks/provider` | provedor, via gateway, sem JWT | resultado do checkout, com assinatura HMAC |
| `GET /payments/docs` | gateway, público | OpenAPI (Swagger UI) |
| `GET /health`, `GET /health/ready` | probes; `/health/payment` no gateway | o `ready` testa o banco e não depende do RabbitMQ |

Os erros saem como `application/problem+json`.

### `POST /payments`

```jsonc
{
  "registrationId": "b0c1...",          // obrigatório; uma cobrança por inscrição
  "userId": "6f1c2b9e-...",             // obrigatório (uuid do identity)
  "amountCents": 8990,                  // obrigatório, em centavos
  "currency": "BRL",                    // opcional
  "activityId": "...", "eventId": "...",// opcionais, vão nos eventos
  "orgId": "00000000-...",              // opcional; organizer/staff dessa organização veem a cobrança (RN07)
  "description": "Workshop de K8s",     // opcional, aparece no checkout
  "expiresAt": "2026-05-10T14:15:00Z"   // opcional: fim da reserva. Sem ele, agora + 15 min
}
```

O header `traceparent` (W3C) é opcional. Ele é guardado e vai em todos os eventos da cobrança, para dar para seguir a inscrição entre os serviços.

| Status | Quando |
|---|---|
| `201` | cobrança criada; a resposta traz o `checkoutUrl` |
| `200` | já existia cobrança para o `registrationId`: devolve a mesma (retry seguro) |
| `409` | já existe cobrança com outro valor ou usuário, ou a cobrança já foi finalizada |
| `422` | dados inválidos, ou `expiresAt` no passado |
| `503` | o provedor está fora do ar ou demorou mais que 1,5 s (`Retry-After: 5`). O Registration libera a vaga |

Resposta (os campos são os mesmos no `GET`):

```json
{
  "id": "e0085fe3-...", "registrationId": "b0c1...", "userId": "6f1c...", "activityId": null,
  "eventId": null, "orgId": null, "amountCents": 8990, "currency": "BRL", "description": "...",
  "status": "PENDING", "failureReason": null,
  "checkoutUrl": "http://localhost:8080/provider/checkout/chk_...",
  "cardLast4": null, "expiresAt": "...", "confirmedAt": null, "refundedAt": null,
  "createdAt": "...", "updatedAt": "..."
}
```

O `checkoutUrl` só vem preenchido enquanto a cobrança está `PENDING`.

## Estados

```
PENDING ──webhook aprovado──► CONFIRMED ──registration.refund_requested / cancelled──► REFUND_PENDING ──► REFUNDED
   │ ──webhook recusado───► DECLINED
   │ ──registration.expired──► EXPIRED ──pagou mesmo assim (corrida)──► CONFIRMED (late=true)
   └ ──registration.cancelled / declined─► CANCELLED ──pagou mesmo assim──► REFUND_PENDING ──► REFUNDED
```

- **Pagamento depois da expiração:** o dinheiro entrou, então a cobrança vira `CONFIRMED` e o `payment.confirmed` sai com `late: true`. O Registration decide: confirma se ainda houver vaga, senão publica `registration.refund_requested`.
- **Pagamento depois do cancelamento:** o Payment estorna direto, sem passar pelo Registration.
- **Cancelar uma inscrição já paga:** o `registration.cancelled` faz o Payment estornar. A política de quando o participante pode cancelar fica no Registration.
- **Inscrição recusada (`registration.declined`):** compensação da saga (Payment indisponível no meio da requisição, evento pai com pagamento recusado, Catalog recusou). Uma cobrança `PENDING` é cancelada e o checkout fechado no provedor, para o participante não pagar uma inscrição que já não existe. Se ela já estava paga, o Registration publica `registration.refund_requested`.

## Eventos

O envelope segue o padrão do projeto: `{ eventId, type, version, occurredAt, traceparent, payload }`. A routing key é o `type`.

**Publicados** (pelo outbox):

| Tipo | Payload, além de `paymentId, registrationId, userId, activityId, eventId, orgId, amountCents, currency, status` |
|---|---|
| `payment.confirmed` | `confirmedAt`, `late` |
| `payment.declined` | `reason` (ex.: `card_declined`) |
| `payment.refunded` | `refundId`, `refundedAt` |

**Consumidos** (fila `q.payment`): `registration.expired`, `registration.cancelled`, `registration.declined` e `registration.refund_requested`, todos com `payload.registrationId`. A deduplicação é pelo `eventId` na inbox do documento da cobrança. Um evento sem `eventId` ou sem `registrationId` vai direto para a DLQ. Um erro transitório devolve a mensagem para a fila; depois de 5 entregas ela vai para a DLQ.

## Confiabilidade

- **Atomicidade documental:** um documento por inscrição (`payment:<sha256(registrationId)>`),
  com UUID público da cobrança preservado, estado, inbox, outbox e leases. Não há
  transação entre documentos nem locks em memória. `409` de `_rev` relê o agregado
  e recalcula a alteração. Estado e evento são persistidos juntos.
- **Outbox:** o relay adquire lease por CAS, publica com publisher confirms e só
  remove eventos confirmados, preservando eventos adicionados concorrentemente.
  Uma queda após publicar e antes do ACK local pode repetir o mesmo `eventId`
  (entrega at-least-once). Leases de 30 s expiram e permitem recuperação por outra réplica.
  Com RabbitMQ fora, o outbox permanece no documento.
- **Chamadas ao provedor fora das transações:** cancelar um checkout ou estornar vira uma ação pendente (`provider_action`). Um worker executa a ação com retry e backoff exponencial (até 5 min).
- **Reconciliação:** uma cobrança `PENDING` é conferida no provedor a cada 60 s, o que cobre webhook perdido. Se passar de `expiresAt` + 2 min sem o Registration avisar, ela expira sozinha e o checkout é cancelado.
- **Idempotência:** só existe uma cobrança por `registrationId`. A idempotency key enviada ao provedor é o id da cobrança. O webhook é deduplicado pelo id do evento.
- **Worker:** views CouchDB indexam ações vencidas; o claim CAS grava lease e token
  persistentes. Um resultado de worker antigo não sobrescreve webhook/cancelamento.
  Chamadas HTTP ficam fora dos retries CAS; checkout e estorno usam chaves idempotentes.
- **Webhook:** o header é `Provider-Signature: t=<unix>,v1=<hex>`, com HMAC-SHA256 de `<t>.<corpo>`. Webhooks com mais de 5 min são recusados (proteção contra replay). Checkout ou valor que não batem com a cobrança são ignorados.

## Segurança e rastreio

- **Rede:** a NetworkPolicy `payment` só aceita conexões do Traefik e de pods com `app=registration`. Como não há autenticação entre serviços no protótipo, é isso que protege o `POST /payments`. O Fake Provider roda no host, fora do cluster; o Payment acessa `fake-provider:8000`, um Service `ExternalName` que resolve para `host.minikube.internal`.
- **Banco exclusivo:** StatefulSet `payment-couchdb`, PVC de 1 Gi e secret
  `payment-couchdb-credentials` próprios. Só pods `app=payment` acessam a porta 5984.
  Não compartilha instância, credenciais ou documentos com o Checkin.
- **Logs:** toda transição sai com `registration=<id> trace=<trace id>`. O trace id vem do `traceparent` recebido no `POST /payments` e é o mesmo que vai nos eventos. Para seguir uma inscrição: `make logs s=payment | grep <registrationId>`.

## Configuração

| Variável | Padrão | |
|---|---|---|
| `COUCHDB_URL` | `http://payment-couchdb:5984` | instância exclusiva |
| `COUCHDB_DATABASE` | `payment` | banco da aplicação |
| `COUCHDB_USER`, `COUCHDB_PASSWORD` | — | obrigatórias; geradas em `secrets/payment-couchdb.env` |
| `RABBITMQ_URL` | `amqp://guest:guest@localhost:5672/` | |
| `PROVIDER_API_URL` | `http://fake-provider:8000` | Service `ExternalName` para o Fake Provider executado no host |
| `PROVIDER_API_KEY`, `PROVIDER_WEBHOOK_SECRET` | — | obrigatórias; secret `payment-provider` |
| `PROVIDER_TIMEOUT_SECONDS` | `1.5` | precisa caber nos 2 s do Registration |
| `CHECKOUT_RETURN_URL` | `http://localhost:8443/app/inscricoes` | para onde o provedor volta; aceita `{registrationId}` e `{paymentId}` |
| `PAYMENT_TTL_SECONDS` | `900` | usado quando não vem `expiresAt` |
| `EXPIRATION_GRACE_SECONDS` | `120` | folga antes de o Payment expirar a cobrança sozinho |
| `RECONCILE_INTERVAL_SECONDS` | `60` | |

## Desenvolvimento

```bash
# Na raiz do repositório:
(cd services/payment && uv sync)
# Em outro terminal: kubectl -n eventhub port-forward svc/payment-couchdb 15984:5984
set -a
source infra/k8s/secrets/payment-couchdb.env
set +a
export TEST_COUCHDB_URL=http://127.0.0.1:15984
export TEST_COUCHDB_USER="$COUCHDB_USER" TEST_COUCHDB_PASSWORD="$COUCHDB_PASSWORD"
make test-payment
```

Os testes criam e removem apenas bancos `test_payment_<uuid>`, nunca o banco
`payment`. Validam concorrência real por `_rev`, webhook, leases, estorno, outbox
e importação. Sem `TEST_COUCHDB_URL`, `uv run pytest` pula os testes com banco;
`make test-payment` exige a variável para não anunciar uma validação incompleta.

## Migrar o histórico PostgreSQL

Em uma implantação antiga, **antes de `make up/build/deploy`**, execute na raiz:

```bash
make migrate-payment-couchdb
```

O comando exige Python/PyYAML, Node, kubectl e minikube (as ferramentas locais do
projeto), constrói a imagem e provisiona só o CouchDB novo. Pausa Registration e
Payment, aguarda o encerramento dos pods e executa um Job de importação offline.
O PostgreSQL é lido numa transação `REPEATABLE READ READ ONLY`: IDs, valores,
estados, datas, checkout, ações/retries, inbox legada e outbox **não publicado**
são preservados. Os registros publicados do outbox permanecem no PostgreSQL.
O importador confere os documentos e a contagem; repetir antes de liberar escritas
não duplica dados, mas divergência no destino aborta sem sobrescrever cobranças.

Só após sucesso o comando troca o deployment para CouchDB, aguarda readiness e
restaura as réplicas do Registration e remove o Job concluído. Durante a janela,
chamadas HTTP falham e os eventos ficam no RabbitMQ; o provedor repete o webhook
e a reconciliação cobre perdas.
Em falha, os serviços permanecem pausados: confira `kubectl -n eventhub logs
job/payment-couchdb-migration` antes de remover esse Job para tentar novamente.
O número original de réplicas fica na annotation
`eventhub.local/payment-migration-replicas` do deployment Registration, inclusive
entre tentativas. Se a troca para CouchDB já ocorreu, não reimporte: conclua o
rollout do Payment, restaure esse número de réplicas do Registration e remova o Job.
Não volte ao PostgreSQL depois de aceitar escritas no CouchDB sem uma migração
reversa. O banco PostgreSQL legado **não é apagado** e não é mais usado no runtime.

## Tela de pagamentos

O frontend usa `GET /payments` autenticado, pagina com `limit/offset` até carregar
as cobranças visíveis e atualiza a cada 5 s. A API filtra usuário/organização (RN07)
antes da leitura; a UI converte centavos para a moeda informada e exibe inclusive
cancelamento, estorno pendente e estorno confirmado. Não há fallback para mocks.
O Reports continua recebendo os mesmos eventos RabbitMQ, sem consultar o CouchDB.

No cluster local, execute `make up` e depois `make fake-provider` em outro terminal. O comando inicia o Fake Provider no IP do host alcançável pelo minikube, configura checkout/webhook via Traefik e mantém o processo em primeiro plano. Veja [services/fake-provider/README.md](../fake-provider/README.md) para os modos de simulação. Os testes de integração de Registration e Payment estão em `make smoke-payment` e `make smoke-registration`.
