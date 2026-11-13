# Teste manual do catálogo pelo Swagger

Este roteiro testa o catálogo através do Traefik e do auth-verifier. Os eventos
criados permanecem no banco, mesmo após o cancelamento.

## 1. Iniciar a aplicação

Na raiz do projeto:

```bash
make up
make status
```

Em outro terminal, mantenha o gateway acessível enquanto executa os testes:

```bash
make port-forward
```

Abra [http://localhost:8080/catalog/docs](http://localhost:8080/catalog/docs).

## 2. Autenticar como organizador

Em outro terminal, solicite um token:

```bash
curl -X POST http://localhost:8080/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"organizer@eventhub.local","password":"eventhub-demo"}'
```

Copie o valor de `accessToken`. No Swagger do catálogo, clique em **Authorize**,
cole o token sem o prefixo `Bearer` e confirme. A senha acima é a padrão dos
usuários de demonstração; caso tenha sido alterada, use a senha configurada.

## 3. Criar e publicar um evento

Em cada operação, clique em **Try it out**, preencha os campos e clique em
**Execute**.

1. Em **Eventos — gestão**, abra `POST /api/v1/events` e envie:

   ```json
   {
     "title": "Congresso de Arquitetura",
     "description": "Evento de teste",
     "modality": "ONLINE",
     "online_url": "https://example.com",
     "starts_at": "2027-06-01T09:00:00Z",
     "ends_at": "2027-06-02T18:00:00Z",
     "capacity": 100,
     "seats_taken": 10,
     "price": 0
   }
   ```

   Use datas futuras, com fuso horário, se as datas do exemplo já tiverem
   passado. A resposta deve ser **201** e o status, `DRAFT`. Copie o `id`.

2. Em **Atividades — gestão**, abra
   `POST /api/v1/events/{event_id}/activities`, informe o ID e envie:

   ```json
   {
     "title": "Oficina de microsserviços",
     "starts_at": "2027-06-01T10:00:00Z",
     "ends_at": "2027-06-01T12:00:00Z",
     "capacity": 30
   }
   ```

   Se tiver alterado as datas do evento, ajuste as da atividade para que ela
   fique dentro do período do evento. A resposta deve ser **201**.

3. Em **Eventos — gestão**, execute
   `POST /api/v1/events/{event_id}/publish` com o ID do evento. A resposta deve
   ser **200**.
4. Em **Eventos — consulta pública**, execute `GET /api/v1/public/events` e
   confira se o evento aparece. Em **Atividades — consulta pública**, consulte
   `GET /api/v1/public/events/{id_or_slug}/activities` para ver sua programação.

## 4. Testar autenticação e cancelamento

Para verificar a proteção, clique em **Authorize → Logout** e execute
`GET /api/v1/events`: o esperado é **401**. A consulta pública continua
acessível.

Para cancelar o evento, autentique-se novamente e execute
`POST /api/v1/events/{event_id}/cancel` com o corpo:

```json
{"reason": "Teste concluído"}
```

A resposta deve ser **200**. Após o cancelamento, a consulta pública do evento
por ID deve retornar **404**.

## 5. Verificar os eventos RabbitMQ

Para abrir a interface de gerenciamento, execute em outro terminal:

```bash
make rabbitmq-ui
```

Abra [http://localhost:15672](http://localhost:15672) e use as credenciais de
`infra/k8s/secrets/rabbitmq.env`. O exchange é `eventhub.events`, com routing
keys distintas, como `catalog.event.created` e `catalog.activity.created`.
Consumir mensagens de uma fila pela interface pode removê-las de uma fila usada
por outros serviços.

Para verificar automaticamente a publicação sem consumir as filas existentes,
execute `make test-catalog-events`. Esse teste cria recursos de teste e publica
mensagens nas filas com bindings correspondentes. `make smoke-catalog` e
`make smoke` também executam verificações pelo gateway e criam registros de teste.

## 6. Inscrever participante no evento ou na atividade

Antes de cancelar o evento da seção 4, abra
[http://localhost:8080/registration/docs](http://localhost:8080/registration/docs).
Cadastre e autentique um participante (não use o token de organizador):

```bash
curl -X POST http://localhost:8080/auth/register \
  -H 'Content-Type: application/json' \
  -d '{"email":"participante-teste@example.com","password":"senha-teste-eventhub","name":"Participante teste"}'

curl -X POST http://localhost:8080/auth/login \
  -H 'Content-Type: application/json' \
  -d '{"email":"participante-teste@example.com","password":"senha-teste-eventhub"}'
```

Se a conta já existir, faça somente o login. Em **Authorize**, informe o token.
Execute `POST /api/v1/registrations`, preenchendo `Idempotency-Key` com uma chave
nova, por exemplo `teste-evento-1`, e o corpo:

```json
{"targetId": "ID_DO_EVENTO"}
```

A resposta deve ser **202**, `kind: "event"` e `status: "pending_catalog"`.
A confirmação só ocorre após a resposta do Catalog pelo RabbitMQ. Não cria
inscrições em atividades. Consulte `GET /api/v1/registrations/{id}` até
`status: "confirmed"`, ou `GET /api/v1/registrations/me`. Após alguns
segundos, o Catalog deve mostrar `seats_taken: 11` e `seats_available: 89`.
Repita com a mesma chave para receber a mesma inscrição sem ocupar outra vaga.

Para uma atividade, envie seu ID em `targetId`, usando outra chave. Se não tiver
inscrição no evento, ela será criada na mesma transação quando houver vaga; uma
atividade lotada não cria inscrição no evento. Evento e atividade possuem
capacidades próprias. Com `waitlist_enabled: true` na criação/edição do destino,
lotação retorna `waitlisted`; sem a flag, retorna 409. Use dois participantes em
espera e cancele a inscrição que ocupa a última vaga: somente o primeiro deve ser
promovido. A espera não reserva nem cobra.

Execute `POST /api/v1/registrations/{id}/cancel` usando o ID da inscrição no
evento. A resposta deve ser **200**, as atividades desse participante também
serão canceladas e o Catalog voltará a mostrar 90 vagas disponíveis. A ocupação
externa inicial de 10 vagas não é removida. Cancelamento pelo participante após
o início do destino retorna 409.

Para testar gestão, autorize novamente com o token de organizador e execute
`PATCH /api/v1/registrations/events/{id}/seats`:

```json
{"capacity": 120, "occupied": 15}
```

`occupied` é o total, incluindo confirmações, não um incremento. Valores menores
que as inscrições confirmadas/pedidos em `pending_catalog`, ou capacidade menor que ocupação + reservas
retornam **409**. Capacidade de atividade é alterada por
`PATCH /api/v1/registrations/activities/{id}/capacity`, não pelo Catalog.

Com `price` maior que zero, a inscrição fica `pending_payment`; evento e atividade
possuem pagamentos separados. A resposta traz o `checkoutUrl` do Payment: abra-o
no navegador e pague com `4242 4242 4242 4242` (aprova) ou `1111 1111 1111 1111`
(recusa). Sem pagamento, as reservas expiram em 15 minutos, liberando vagas. Uma atividade
gratuita de evento pago também aguarda a confirmação do evento.
Enquanto aguarda pagamento, a reserva bloqueia capacidade no Registration, mas
não altera a disponibilidade pública do Catalog. O contrato de mensagens e as
regras de reembolso estão no [README](../README.md#pagamentos-e-confirmação).
Consultas públicas usam CQRS e são eventualmente consistentes após CRUD.

Para a validação automática com três réplicas:

```bash
kubectl -n eventhub scale deployment/registration --replicas=3
make smoke-registration
```
