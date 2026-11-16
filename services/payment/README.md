# Payment

Cobranças das atividades pagas (RF07). Python 3.13, FastAPI, asyncpg e aio-pika. O provedor de pagamento é simulado pelo [fake-provider](../fake-provider).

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
3. O provedor manda o webhook para o Traefik (`POST /webhooks/provider`). O Payment confere a assinatura, muda o estado e grava o evento no outbox na mesma transação.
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

**Consumidos** (fila `q.payment`): `registration.expired`, `registration.cancelled`, `registration.declined` e `registration.refund_requested`, todos com `payload.registrationId`. A deduplicação é pelo `eventId` (tabela `processed_events`). Um evento sem `eventId` ou sem `registrationId` vai direto para a DLQ. Um erro transitório devolve a mensagem para a fila; depois de 5 entregas ela vai para a DLQ.

## Confiabilidade

- **Transactional Outbox:** a mudança de estado e o evento são gravados na mesma transação. O relay publica com publisher confirms e `FOR UPDATE SKIP LOCKED`, então várias réplicas não publicam o mesmo evento. Com o RabbitMQ fora, os pagamentos continuam e os eventos saem quando o broker volta.
- **Chamadas ao provedor fora das transações:** cancelar um checkout ou estornar vira uma ação pendente (`provider_action`). Um worker executa a ação com retry e backoff exponencial (até 5 min).
- **Reconciliação:** uma cobrança `PENDING` é conferida no provedor a cada 60 s, o que cobre webhook perdido. Se passar de `expiresAt` + 2 min sem o Registration avisar, ela expira sozinha e o checkout é cancelado.
- **Idempotência:** só existe uma cobrança por `registrationId`. A idempotency key enviada ao provedor é o id da cobrança. O webhook é deduplicado pelo id do evento.
- **Webhook:** o header é `Provider-Signature: t=<unix>,v1=<hex>`, com HMAC-SHA256 de `<t>.<corpo>`. Webhooks com mais de 5 min são recusados (proteção contra replay). Checkout ou valor que não batem com a cobrança são ignorados.

## Segurança e rastreio

- **Rede:** a NetworkPolicy `payment` só aceita conexões do Traefik e de pods com `app=registration`. Como não há autenticação entre serviços no protótipo, é isso que protege o `POST /payments`. A policy `fake-provider` deixa o provedor receber só do Payment e do Traefik, e sair só para o Traefik e o DNS.
- **Logs:** toda transição sai com `registration=<id> trace=<trace id>`. O trace id vem do `traceparent` recebido no `POST /payments` e é o mesmo que vai nos eventos. Para seguir uma inscrição: `make logs s=payment | grep <registrationId>`.

## Configuração

| Variável | Padrão | |
|---|---|---|
| `DATABASE_URL` | — | obrigatória |
| `RABBITMQ_URL` | `amqp://guest:guest@localhost:5672/` | |
| `PROVIDER_API_URL` | `http://fake-provider` | |
| `PROVIDER_API_KEY`, `PROVIDER_WEBHOOK_SECRET` | — | obrigatórias; secret `payment-provider` |
| `PROVIDER_TIMEOUT_SECONDS` | `1.5` | precisa caber nos 2 s do Registration |
| `CHECKOUT_RETURN_URL` | `http://localhost:5173/app/inscricoes` | para onde o provedor volta; aceita `{registrationId}` e `{paymentId}` |
| `PAYMENT_TTL_SECONDS` | `900` | usado quando não vem `expiresAt` |
| `EXPIRATION_GRACE_SECONDS` | `120` | folga antes de o Payment expirar a cobrança sozinho |
| `RECONCILE_INTERVAL_SECONDS` | `60` | |

## Desenvolvimento

```bash
uv sync
docker run -d --rm --name payment-testdb -e POSTGRES_PASSWORD=test -p 55432:5432 postgres:17
TEST_DATABASE_URL=postgresql://postgres:test@localhost:55432/postgres uv run pytest
```

Sem `TEST_DATABASE_URL`, só os testes unitários rodam e os de integração são pulados.
