# Check-in (Go)

Serviço HTTP + RabbitMQ com banco **CouchDB documental exclusivo** (`checkin`).
Não acessa bancos nem HTTP de outros serviços. Não usa locks/contadores em memória:
o controle de concorrência é o CAS (`_rev`) do CouchDB, compatível com múltiplas réplicas.

## Executar

Requer CouchDB 3 e RabbitMQ 4 com exchange topic durável `eventhub.events` e fila
**já provisionada** `q.checkin` quorum, `x-delivery-limit: 5`, DLX `eventhub.dlx`,
dead-letter routing key `q.checkin.dlq`. O serviço faz declaração **passiva** da fila
e bindings idempotentes; não altera argumentos da topologia.

```sh
cd services/checkin
cp .env.example .env
# Configure segredos locais e endereços acessíveis a partir do container.
docker build -t eventhub/checkin:local .
docker run --rm --env-file .env --network SUA_REDE eventhub/checkin:local
```

Variáveis:

| Variável | Uso |
|---|---|
| `COUCHDB_URL` | URL base, ex. `http://couchdb:5984` (**sem** `/checkin`) |
| `COUCHDB_USER`, `COUCHDB_PASSWORD` | Credencial administrativa **local e exclusiva**; necessária para criar banco e `_security` |
| `RABBITMQ_URL` | URL AMQP, incluindo usuário, senha e vhost |
| `PORT` | Padrão `3000` |
| `CHECKIN_PENDING_TTL` | Padrão `30s`; duração Go entre `1s` e `5m`. O deployment usa `120s`: o Catalog republica eventos e atividades no boot antes de responder, e um reinício pode passar de 30 s |

O boot cria `checkin` e configura `_security.admins` e `_security.members` com
somente o usuário configurado, recusando iniciar sem essa proteção. Usuários
administradores do servidor CouchDB continuam tendo os privilégios do próprio
CouchDB: não compartilhe essas credenciais nem exponha o banco ao navegador.
Use volume persistente para CouchDB. As dependências recebem reconexão automática
e logs JSON sem credenciais. SIGTERM drena HTTP e encerra consumer/relay.

Não publique a porta deste serviço externamente: somente o gateway deve alcançá-lo.
O gateway remove headers de identidade recebidos do cliente antes do ForwardAuth.
Na implantação, configure NetworkPolicy/rede protegida e encaminhe as rotas abaixo
sem remover seus prefixos. Este diretório não altera manifests de infraestrutura.

## HTTP

Todas as rotas de negócio exigem `X-User-Id`, `X-User-Roles` contendo `organizer`
ou `staff` (lista por vírgula) e `X-Org-Id` igual à organização do alvo no snapshot
do Catalog. Corpo de POST não fornece identidade nem autorização.
Esses headers são internos: clientes e Swagger enviam somente `Authorization: Bearer JWT`
ao gateway. O OpenAPI declara Bearer global e servidor relativo à origem do gateway;
as probes de saúde são isentas. A página `/checkin/docs` é documentação HTML, não
embute Swagger UI; importe o JSON no Swagger UI para usar Authorize/Try it out.
O serviço confia na fronteira de rede e não verifica JWT diretamente: publicar uma
rota de negócio sem strip + ForwardAuth permitiria forjar identidade. Somente docs,
OpenAPI e probes podem ser públicos sem ForwardAuth; nunca `/api/v1/checkins/`.

Para manifests com `containerPort: 8000`, configure **`PORT=8000`** explicitamente:
`containerPort` sozinho não altera o listener, cujo padrão é `3000`.

| Método | Rota | Resultado |
|---|---|---|
| GET | `/api/v1/checkins/targets/{targetId}/registrations` | Array de inscrições do evento **ou** atividade |
| POST | `/api/v1/checkins/registrations/{registrationId}` | `202` nova validação; `200` replay pending/confirmed |
| GET | `/api/v1/checkins/registrations/{registrationId}` | Polling da situação |
| GET | `/health` | Liveness |
| GET | `/health/ready` | CouchDB + sessão RabbitMQ, `503` se indisponíveis |
| GET | `/checkin/openapi.json` | OpenAPI 3.1 |
| GET | `/checkin/docs` | Documentação HTML sem dependências externas |

Item retornado:

```json
{
  "registrationId": "uuid",
  "participantId": "uuid",
  "participantName": "Nome real",
  "participantEmail": "pessoa@example.org",
  "eventId": "uuid",
  "targetId": "uuid",
  "kind": "event",
  "status": "confirmed",
  "checkinStatus": "pending"
}
```

`checkinStatus`: `none`, `pending`, `confirmed`, `rejected`; `reason` e `checkedInAt`
são opcionais. `status` é sempre o estado da **inscrição**, independente da presença.
POST e GET individual retornam o item completo sem wrapper, incluindo nome/e-mail;
a listagem retorna um array. POST `202` indica nova request; `200`, replay. Uma
resposta do Catalog concorrente pode avançar o estado antes da leitura HTTP final.
Erros usam `application/problem+json`: `401` identidade ausente, `403` papel/org,
`404` inscrição ainda não conhecida, `409` inscrição não confirmada ou presença
já registrada por inscrição anterior do mesmo participante/alvo, `503` dependência,
conflito CAS esgotado ou snapshot de alvo/perfil indisponível. Nunca substitui nome
por ID nem devolve e-mail vazio. O cliente deve repetir `503` após sincronização.

## Fluxo e persistência

1. `registration.confirmed/cancelled` cria/atualiza o agregado determinístico
   `attendance:SHA256(participantId + NUL + targetId)`. Evento e atividade têm alvos
   distintos; uma presença não implica a outra. `eventId` não é o ID do envelope.
2. O POST exige inscrição `CONFIRMED`, perfil e alvo disponíveis; grava **no mesmo
   documento** inscrição, request pending e outbox `checkin.attendance.requested`.
   O `requestId` é exatamente o `eventId` fixo do envelope da request.
3. Catalog valida relação evento/atividade, organização, publicação e período de
   processamento e `requestedAt`: início inclusivo, fim exclusivo. Check-in **não**
   decide essa regra usando snapshots locais nem confirma antes da resposta.
4. `catalog.checkin.accepted/rejected` deve corresponder a request, inscrição,
   participante, evento, alvo, kind e organização atuais. Respostas antigas são
   ignoradas; correlações inválidas vão à DLQ. Cancelamento/reinscrição durante
   pending muda o mesmo agregado por CAS e impede confirmação da tentativa antiga.
5. Accepted válido grava presença `confirmed`, `checkedInAt=requestedAt` e outbox
   `attendance.checked_in` **atomicamente no mesmo PUT**. Rejected persiste `reason`.
   Cancelamento posterior preserva a presença histórica, mas não permite novo POST.
   Nova inscrição do mesmo participante/alvo não produz uma segunda presença.
6. Timeout transforma pending em rejected com `validation_timeout`, nunca presença.
   GET/listagem/relay recuperam pendências expiradas; um novo POST após rejeição
   cria nova request. Enquanto pending, repetir POST não renova o prazo.

Outbox usa mensagens persistentes, publicação obrigatória e **publisher confirms**.
Somente remove cada entrada por CAS depois do ACK do broker; falha antes da remoção
pode republicar o **mesmo eventId** (entrega at-least-once). Consumidores devem
deduplicar, inclusive Certificates. Duas réplicas podem publicar a mesma entrada;
não há promessa de exactly-once na rede, mas só uma presença por participante/alvo.
CAS tem até 20 tentativas com backoff limitado; esgotamento é erro explícito.
Inbox `processed` no agregado deduplica eventos de inscrição; respostas são
idempotentes pelo requestId/estado, snapshots por updatedAt.

Para smoke no CouchDB: há **um** documento `docType=attendance` por participante/alvo,
com `_id = "attendance:" + hexLower(SHA256(participantId + "\x00" + targetId))`.
Inscrição, request, `checkinStatus`, `checkedInAt` e outbox ficam nesse documento.
Também existem documentos `target:<id>` e `profile:<id>`: não conte todos os docs
do banco como presenças. Filtre o prefixo `attendance:` e `checkinStatus=confirmed`.

### Contratos RabbitMQ

Envelope: `{eventId,type,version:1,occurredAt,traceparent,payload}`.

Bindings consumidos: `registration.confirmed`, `registration.cancelled`, `registration.updated`,
`catalog.event.*`, `catalog.activity.*`, `catalog.checkin.*`, `identity.user.updated`.

- Registration: `{id,participantId,eventId,activityId:null|uuid,kind,status,...}`.
  Ordenação pelo `occurredAt`; cancelamento da mesma inscrição vence empate.
  Cancelamento de uma inscrição antiga não cancela outra inscrição confirmada do
  participante; no replay com timestamps iguais a inscrição ativa prevalece sobre
  históricos cancelados. Todas as inscrições distintas são preservadas em
  `registrations`, com timestamp por inscrição em `registrationTimes`, no mesmo
  agregado participante/alvo; a listagem retorna cada uma delas, incluindo históricas.
  `registration.updated` aceita `pending_payment`, `pending_catalog`, `waitlisted`,
  `confirmed`, `cancelled`, `expired`, `declined` e `createdAt` opcional.
  Só `confirmed` permite presença. Cancelamento é terminal para a mesma inscrição.
  Todas as inscrições/estados precisam ser reemitidos
  pelo serviço dono; este serviço não recupera histórico em banco alheio.
- Catalog event: `{event:{id,title,organization_id,status,updated_at,...}}`.
- Catalog activity: `{activity:{id,event_id,title,status,updated_at,...},organizationId,eventStatus}`.
- Identity: `{id,name,email,updatedAt}`; replay de perfis no boot do Identity.
- Request publicada: `{registrationId,participantId,eventId,targetId,kind,organizationId,requestedAt,requestId}`.
- Resposta do Catalog: todos os identificadores da request + `reason` em rejected
  (`requestedAt` espelhado é permitido, mas a data persistida da request é soberana).
  Requests novas usam UTC com precisão de microssegundos para interoperar com
  Pydantic. Se `requestedAt` estiver na resposta, é comparado como instante truncado
  a microssegundos (também aceita offsets equivalentes e requests antigas com nanos).
  Diferenças além desse truncamento são rejeitadas; logs nomeiam os campos divergentes.
- Presença publicada: `{registrationId,participantId,targetId,eventId,kind,checkedInAt,participantName,participantEmail}`.

Mensagens malformadas são rejeitadas sem requeue (DLQ); falhas transitórias recebem
NACK/requeue e o limite de entregas é o configurado na fila quorum.

### Recorte do protótipo

Roster, busca por inscrição e relay usam varredura por prefixo no índice primário
`_all_docs`, sem Mango/design documents. Adequado ao volume de demonstração; para
grandes volumes implementar paginação/projeções indexadas, sem quebrar a atomicidade
da presença/outbox. O snapshot inclui título e organização; a janela temporal
continua exclusivamente sob validação do Catalog.

## Testes e build

Com Go 1.24+:

```sh
go test -count=1 -cover ./...
go test -race ./...
go vet ./...
CGO_ENABLED=0 go build .
```

Sem Go no host (cache fica somente neste diretório):

```sh
docker run --rm -u "$(id -u):$(id -g)" \
  -e GOCACHE=/src/.cache/go-build -e GOPATH=/src/.cache/go \
  -v "$PWD:/src" -w /src golang:1.24-alpine \
  sh -c 'go test -count=1 -cover ./... && go vet ./... && CGO_ENABLED=0 go build -o .cache/checkin .'
```

Para `-race`, use `golang:1.24` (Debian com compilador C), não Alpine sem GCC.
Os testes unitários usam `httptest` como CouchDB com `_rev` realista e cobrem
concorrência entre requests/accepted, atomicidade, cancelamento, correlação,
timeout/retry, identidade, snapshots e republicação com ID estável.

O teste `TestIntegrationCouchDBRabbitMQ` é opt-in e requer **instâncias descartáveis,
isoladas** de CouchDB/RabbitMQ. Ele provisiona topologia de teste, publica os snapshots,
exercita HTTP → request → Catalog accepted → presença, publisher confirm, deduplicação
e bloqueio de leitura anônima. **Não aponte para o ambiente da aplicação.**

```sh
CHECKIN_TEST_COUCHDB_URL=http://localhost:5984 \
CHECKIN_TEST_COUCHDB_USER=checkin_admin \
CHECKIN_TEST_COUCHDB_PASSWORD=seu-segredo \
CHECKIN_TEST_RABBITMQ_URL=amqp://guest:guest@localhost:5672/ \
go test -run TestIntegrationCouchDBRabbitMQ -v .
```
