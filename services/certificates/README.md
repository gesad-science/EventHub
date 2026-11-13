# Certificates

Emissão, consulta e validação pública de certificados (RF10, RN06). Python 3.12 / FastAPI,
SQLAlchemy, Alembic, Pillow e o banco `certificates` no PostgreSQL compartilhado (database per
service). OpenAPI em `/certificates/docs` pelo gateway.

## Endpoints

| Método e rota | Quem | O que faz |
|---|---|---|
| `POST /api/v1/certificates` | organizer/staff (gateway: `jwt-auth-organizer`) | Verifica RN06/RN07, gera o código e a imagem PNG, grava e publica `certificate.issued`. `201` na emissão; `200` com o mesmo certificado se já existir (idempotente por participante + atividade). |
| `GET /api/v1/certificates/me` | autenticado | Certificados do próprio usuário |
| `GET /api/v1/certificates/managed` | organizer/staff | Certificados da organização do token |
| `DELETE /api/v1/certificates/{id}` | organizer/staff da organização | Remove certificado e PNG, invalida o código e permite reemissão; `204`, `404` se ausente ou de outra organização |
| `GET /api/v1/certificates/targets` | organizer/staff | Eventos e atividades da organização |
| `GET /api/v1/certificates/targets/{targetId}/participants` | organizer/staff | Participantes com inscrição confirmada e presença no destino; `{id, name, email}` |
| `GET /api/v1/certificates/{id}` | dono ou organizador da organização | Detalhes |
| `GET /api/v1/certificates/{id}/image` | dono ou organizador da organização | PNG do certificado (`ETag` = SHA-256) |
| `GET /api/v1/public/certificates/validate/{code}` | público, com rate limit | `{ "code", "valid": true/false, "certificate": {...} }` |

Corpo da emissão:

```json
{ "participantId": "<uuid do usuário>", "targetId": "<uuid da atividade ou do evento>" }
```

Erros em `application/problem+json`: `403` sem papel de organizador, `404` alvo de outra
organização (RN07, sem revelar que existe), `409` participante não elegível (os motivos vêm em
`errors`), `503` destino ou perfil ainda não sincronizado (consistência eventual).
O nome é recuperado no backend a partir da projeção do Identity; nomes enviados pelo cliente são ignorados.

## Regras de emissão (RN06)

Todas são avaliadas e todos os motivos voltam no `409`:

1. a atividade (ou evento) não está cancelada nem excluída;
2. o evento está publicado;
3. critério de presença, escolhido por `ELIGIBILITY_MODE`:
   - `attendance` (padrão): exige `attendance.checked_in` do Checkin;
   - `registration`: aceita inscrição confirmada (`registration.confirmed`), útil para demonstrar
     o contrato isoladamente, mas não satisfaz a exigência de presença do RF10.
4. a inscrição no destino está confirmada, independentemente do modo de elegibilidade.

Por decisão funcional, a emissão é permitida antes do término do evento ou atividade:
`ends_at` não é uma condição de elegibilidade. Inscrição, presença e autorização continuam obrigatórias.

O conteúdo do certificado (nome, título, data) é congelado na emissão; mudanças posteriores no
Catalog não alteram certificados emitidos.

O deployment Kubernetes usa `attendance`, preservando a exigência de presença
do RF10. O modo `registration` não deve ser usado para validar essa regra.
Na interface do organizador, **Certificados → Emitir certificado** oferece seletores
de evento, atividade opcional e participante (nome/e-mail), sem digitação de IDs.
Só aparecem participantes inscritos e presentes no destino. O botão **Certificado**
também aparece por participante nas listas de inscritos; recusas são exibidas na tela.
Perfis vêm do banco do Identity por eventos, preservando o isolamento entre serviços.
O Alembic cria `user_profiles` antes de iniciar os workers, inclusive em bancos existentes.

Nos cartões de certificados do organizador, **Remover certificado** pede confirmação.
A remoção é definitiva e publica `certificate.deleted` na mesma transação via outbox.
O certificado sai das listas e seu código deixa de validar. Inscrição e presença são
preservadas: uma nova emissão usa as regras atuais e gera outro ID, código e PNG.
Cópias de PNG já baixadas não são apagadas, mas a validação do código antigo retorna `valid: false`.

## Disponibilidade no gateway

Se a interface retornar HTTP 404 para listagem, confirme que a infraestrutura
do serviço foi aplicada, não apenas os arquivos do frontend:

```bash
make up
curl -f http://localhost:8080/health/certificates
```

O comando cria/atualiza o banco e aguarda os deployments. Com `make port-forward`
ativo, o health e `/certificates/docs` devem retornar 200. Sem token, a listagem
deve retornar 401, não 404. Os comandos abaixo validam também as rotas protegidas.

## Código de autenticação

`EH-XXXX-XXXX-XXXX`: alfabeto Crockford Base32 (sem I, L, O, U), 11 símbolos de `secrets`
(55 bits) e 1 dígito verificador Luhn mod 32. A validação aceita minúsculas, espaços, ausência de
hífens/prefixo e confusões O/0 e I/L/1. Um código com dígito verificador errado é recusado sem
consultar o banco; qualquer erro de um único caractere é detectado. A rota pública passa pelo
`auth-ratelimit` do Traefik, o que inviabiliza enumeração.

## Integração (RabbitMQ)

Fila `q.certificates` (quorum, `x-delivery-limit: 5`, DLQ `q.certificates.dlq`). Os bindings
estão em `infra/k8s/rabbitmq/topology.json` e o serviço também os declara ao conectar (idempotente),
então não é preciso reiniciar o broker num cluster existente.

| Consome | Para quê |
|---|---|
| `catalog.event.*`, `catalog.activity.*` | cópia local de eventos/atividades (título, organização, status, término) |
| `attendance.checked_in` | presença (critério `attendance`) |
| `registration.updated`, `registration.confirmed`, `registration.cancelled` | estado atual das inscrições e filtro de participantes |
| `identity.user.updated` | perfil versionado do usuário (nome/e-mail) para seleção e emissão |

| Publica | Payload |
|---|---|
| `certificate.issued` | `certificateId, code, participantId, participantName, kind, targetId, eventId, organizationId, title, eventTitle, issuedAt, validationPath` |
| `certificate.deleted` | Mesmo payload identificador do certificado removido |

Contrato de `attendance.checked_in` (publicado pelo Checkin Go), no envelope padrão
`{ eventId, type, version, occurredAt, traceparent, payload }`:

```json
{ "participantId": "<uuid>", "targetId": "<uuid da atividade ou evento>", "eventId": "<uuid>", "checkedInAt": "2026-11-12T15:00:00Z" }
```

Também são aceitos `userId` no lugar de `participantId` e `activityId` no lugar de `targetId`.

Garantias: o `eventId` é deduplicado na tabela `processed_events`, na mesma transação da
aplicação do evento. Versões antigas do Catalog não sobrescrevem as novas (`updated_at`), e
cancelamento/exclusão são terminais. Mensagens inválidas são reenviadas e, depois de 5 entregas,
vão para a DLQ sem travar a fila. A publicação usa Transactional Outbox, com relay
`FOR UPDATE SKIP LOCKED` e confirmação do broker.

## Arquitetura do código

```
app/
  api/            controllers finos (routes.py), DTOs camelCase (schemas.py), identidade dos headers (deps.py)
  services.py     casos de uso: IssueCertificateService, CertificateQueryService, ValidateCertificateService
  eligibility.py  RN06 como Specification + Composite (AllOf) e EligibilityPolicyFactory (Strategy do critério de presença)
  codes.py        CodeGenerator (interface) e CrockfordCodeGenerator
  rendering.py    CertificateRenderer (interface) e PillowCertificateRenderer
  repositories.py interfaces Repository + Unit of Work e implementações SQLAlchemy
  messaging/      envelope + OutboxWriter, handlers por tipo de evento + MessageDispatcher,
                  OutboxRelay e QueueConsumer (Template Method sobre BackgroundWorker)
  container.py    composition root: único lugar que instancia as implementações concretas
  models.py       tabelas; migrations/ (Alembic) cria o schema
```

Os casos de uso dependem só de abstrações (Unit of Work, repositórios, gerador, renderizador e
política), injetadas pelo construtor. Por isso os testes trocam banco e broker por fakes em memória.

Emissões concorrentes do mesmo par participante/alvo são resolvidas pela constraint
`uq_certificates_participant_target`: a transação perdedora recebe o certificado vencedor. As
migrações rodam no início do container com advisory lock, então várias réplicas podem subir juntas.

## Configuração

| Variável | Padrão | |
|---|---|---|
| `DATABASE_URL` | — | `postgresql+psycopg://certificates:…@postgres:5432/certificates` |
| `RABBITMQ_HOST`, `RABBITMQ_USER`, `RABBITMQ_PASSWORD` | `rabbitmq`, `eventhub`, — | |
| `ELIGIBILITY_MODE` | `attendance` | `attendance` ou `registration` |
| `PUBLIC_BASE_URL` | `http://localhost:8080` | impresso no certificado para validação |
| `MESSAGING_ENABLED` | `true` | `false` para rodar a API sem broker |

## Testes

```bash
make test-certificates     # test_certificates.py dentro do pod: unitários + PostgreSQL real (schema temporário, apagado no fim)
make smoke-certificates    # test_certificates.sh pelo gateway: Identity → Catalog → RabbitMQ → Certificates
```

`test_certificates.py` também roda localmente (`cd services/certificates && python3 test_certificates.py`,
com as dependências de `requirements.txt`). Os testes com PostgreSQL rodam se `DATABASE_URL` estiver
definida e incluem 8 emissões concorrentes, que precisam resultar em um único certificado.

`test_certificates.sh` cria contas e um evento real no Catalog em andamento (`ACTIVITY_SECONDS`, padrão 3600 s)
e simula inscrição e check-in publicando `registration.confirmed` e `attendance.checked_in`.
O perfil vem do Identity real. Ele verifica a autenticação no gateway,
RN06, RN07, a idempotência, a imagem PNG, a validação pública e a publicação de
`certificate.issued`. No fim, cancela o evento; contas e certificado permanecem no banco.
