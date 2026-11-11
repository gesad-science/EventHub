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
     "ends_at": "2027-06-02T18:00:00Z"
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
