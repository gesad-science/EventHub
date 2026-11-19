# Fake Provider

Provedor de pagamento simulado (Python 3.13, FastAPI). Faz o papel de um gateway de pagamento externo, no estilo de um checkout hospedado: o EventHub nunca recebe o número do cartão. Guarda tudo em memória e roda com uma réplica só.

## Cartões de teste

| Cartão | Resultado |
|---|---|
| `4242 4242 4242 4242` | `approved` |
| `1111 1111 1111 1111` | `declined` (`card_declined`) |
| outro | 422; o checkout continua aberto |

`PROVIDER_MODE` muda essa regra para simular falhas: `card` (padrão), `approve`, `decline`, `random` ou `timeout`. No modo `timeout`, o checkout fica em `processing` e nenhum webhook é enviado. `PROVIDER_LATENCY_MS` atrasa as respostas da API.

## API (usada pelo Payment)

Exige o header `Authorization: Bearer <PROVIDER_API_KEY>`. Não tem rota no gateway.

| Método e rota | O que faz |
|---|---|
| `POST /v1/checkouts` | cria o checkout. Corpo: `{ reference, amountCents, currency, description?, returnUrl, expiresAt? }`. Com o header `Idempotency-Key`, uma repetição devolve o mesmo checkout (200) |
| `GET /v1/checkouts/{id}` | estado atual: `open`, `processing`, `approved`, `declined`, `cancelled`, `expired` ou `refunded` |
| `POST /v1/checkouts/{id}/cancel` | cancela um checkout `open` ou `processing`. Se ele já foi pago ou recusado, responde 409 com o estado atual |
| `POST /v1/checkouts/{id}/refund` | estorna um checkout `approved`. É idempotente: repetir devolve o mesmo `refundId` |

O checkout devolvido tem `{ id, url, status, reference, amountCents, currency, description, reason, cardLast4, refundId, expiresAt, createdAt }`.

## Checkout hospedado (navegador)

Fica exposto pelo gateway em `/provider/checkout/{id}`:

- `GET` mostra a página de pagamento.
- `POST` envia o formulário.
- `POST /provider/checkout/{id}/pay` com `{ "cardNumber": "..." }` faz o mesmo em JSON, para scripts.

## Webhook

Quando um checkout é aprovado ou recusado, o provedor faz `POST` em `WEBHOOK_URL`, que aponta para o gateway:

```json
{ "id": "evt_...", "type": "checkout.approved", "createdAt": "...",
  "data": { "checkoutId": "chk_...", "reference": "<id da cobrança>", "status": "approved",
            "reason": null, "amountCents": 8990, "currency": "BRL", "cardLast4": "4242" } }
```

- **Assinatura:** o header `Provider-Signature: t=<unix>,v1=<hex>` é o HMAC-SHA256 de `<t>.<corpo>` com `PROVIDER_WEBHOOK_SECRET`.
- **Retentativas:** até 8 tentativas, com backoff exponencial (1 s, 2 s, 4 s... até 30 s), sempre com o mesmo `id`.

## Desenvolvimento

```bash
uv sync && uv run pytest
```

## Executar com o minikube

O Fake Provider é executado no host, fora do cluster. O Kubernetes publica um
Service `ExternalName` que aponta para `host.minikube.internal`; Payment chama
a API nesse endereço e Traefik encaminha o checkout hospedado para o mesmo
processo. O webhook do provedor volta ao Payment pelo NodePort do Traefik.

Depois de `make up`, mantenha o processo ativo em um terminal:

```bash
make fake-provider
```

O script carrega as chaves locais de `infra/k8s/secrets/payment-provider.env`,
vincula o servidor ao endereço do host acessível pelos pods e configura `PUBLIC_URL`
e `WEBHOOK_URL` para o gateway do minikube. Para simular resultados ou latência,
inicie-o com `PROVIDER_MODE=decline make fake-provider` ou
`PROVIDER_LATENCY_MS=3000 make fake-provider`. O modo padrão `card` aprova
`4242 4242 4242 4242` e recusa `1111 1111 1111 1111`.
