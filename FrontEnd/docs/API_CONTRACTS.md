# Contratos usados pelo frontend

Os endpoints abaixo são acessados pelo gateway. O contrato completo do catálogo
está em `/catalog/docs`; Registration possui `/registration/docs`.

| Serviço | Método e caminho | Finalidade |
|---|---|---|
| Identity | `POST /auth/register` | Criar participante |
| Identity | `POST /auth/register/organizer` | Criar organizador e nova organização (`email`, `name`, `password`, `organizationName`) |
| Identity | `POST /auth/login` | Obter JWT |
| Identity | `GET /auth/me` | Consultar perfil autenticado |
| Catalog | `GET /api/v1/public/events` | Buscar eventos publicados, com paginação |
| Catalog | `GET /api/v1/public/events/{id}` | Detalhar evento publicado |
| Catalog | `GET /api/v1/public/events/{id}/activities` | Consultar programação |
| Catalog | `GET /api/v1/public/activities/{id}` | Detalhar atividade |
| Catalog | `GET, POST /api/v1/events` | Listar e criar eventos de gestão |
| Catalog | `GET, PATCH /api/v1/events/{id}` | Consultar e editar evento |
| Catalog | `POST /api/v1/events/{id}/publish` | Publicar |
| Catalog | `POST /api/v1/events/{id}/cancel` | Cancelar com `{ "reason": "..." }` |
| Catalog | `GET, POST /api/v1/events/{id}/activities` | Listar e criar atividades |
| Catalog | `PATCH /api/v1/activities/{id}` | Editar atividade |
| Registration | `POST /api/v1/registrations` | Inscrever com `{targetId}` e `Idempotency-Key`; resposta 202 |
| Registration | `GET /api/v1/registrations/me` | Inscrições do participante |
| Registration | `GET /api/v1/registrations/managed` | Inscrições da organização |
| Registration | `GET /api/v1/registrations/{id}` | Consulta do próprio participante |
| Registration | `POST /api/v1/registrations/{id}/cancel` | Cancelar; evento cancela atividades em cascata |
| Registration | `PATCH /api/v1/registrations/events/{id}/seats` | Configurar `{capacity, occupied}` com autorização da organização |
| Registration | `PATCH /api/v1/registrations/activities/{id}/capacity` | Alterar capacidade sem violar inscrições/reservas |
| Checkin | `GET /api/v1/checkins/targets/{targetId}/registrations` | Inscritos no destino, com nome/e-mail, estado da inscrição e presença |
| Checkin | `POST /api/v1/checkins/registrations/{registrationId}` | Solicitar validação de presença; 202 novo, 200 reenvio já pendente/confirmado |
| Checkin | `GET /api/v1/checkins/registrations/{registrationId}` | Consultar validação e presença persistida |

O catálogo utiliza campos em `snake_case`, datas ISO com fuso, modalidades
`PRESENCIAL`, `ONLINE` e `HIBRIDO` e capacidade eventualmente nula
(ilimitada). O adapter traduz esses valores para o domínio interno. As rotas
de gestão requerem JWT e autorização da organização. O Identity não possui
endpoint de edição de perfil nesta integração.

O cadastro de organizador é público e cria uma organização própria; não aceita
associação a uma organização existente nem permite escolher outros papéis. A
criação da conta e da organização é atômica.

Eventos expõem `capacity`, `seats_taken`, `seats_reserved`, `seats_available`
e `price`, além de `waitlist_enabled`. Eventos e atividades aceitam habilitação
da lista na criação/edição. A criação define capacidade, ocupação inicial e preço; após a criação,
capacidade e ocupação são configuradas no Registration, não por PATCH do Catalog.
Isso também vale para a capacidade das atividades. Capacidade nula preserva
eventos/atividades ilimitados; valores finitos devem ser inteiros positivos.
As inscrições retornam `kind` (`event` ou `activity`), `eventId`, `activityId`
(nulo para evento), preço, estado e `checkoutUrl` (página de pagamento do
provedor, preenchida somente em `pending_payment` com cobrança criada). Não existe
endpoint público para confirmar pagamento: o resultado vem do Payment.
Com o Payment indisponível, `POST /api/v1/registrations` de destino pago responde
503 e libera a vaga; repetir a mesma `Idempotency-Key` tenta novamente.

Estados: `pending_catalog`, `pending_payment`, `waitlisted`, `confirmed`,
`cancelled`, `expired`, `declined`. Novos pedidos gratuitos retornam
`pending_catalog`, pagos retornam `pending_payment`, e destinos lotados com fila
habilitada retornam `waitlisted`. Consulte novamente a inscrição para acompanhar
a confirmação assíncrona. Cancelamento após o início retorna 409.

Consultas públicas usam o schema CQRS `catalog_read`; criação/edição/publicação
podem levar alguns instantes até aparecerem na leitura. Reservas pagas não são
projetadas no Catalog antes da aprovação; Registration continua sendo a autoridade
para aceitar ou recusar novos pedidos.

Checkin exige organizer/staff da organização do destino, via ForwardAuth e
autorização no serviço. Swagger em `/checkin/docs`.
DTO: `{registrationId, participantId, participantName, participantEmail, eventId,
targetId, kind, status, checkinStatus, reason?, checkedInAt?}`.
`status` é o estado da inscrição; `checkinStatus` é `none`, `pending`, `confirmed`
ou `rejected`. Somente inscrição `confirmed` permite o POST.
202 não é confirmação de presença: a interface consulta novamente até
`confirmed` ou `rejected` e mostra o motivo de recusa.
Presença requer intervalo `[starts_at, ends_at)` e destino não cancelado.

Certificados exigem organizer/staff da organização do destino:

- `GET /api/v1/certificates/targets`: `[{id, eventId, kind, title, endsAt, status}]`.
- `GET /api/v1/certificates/targets/{targetId}/participants`: `[{id, name, email}]`,
  somente inscritos confirmados com presença nesse destino.
- `POST /api/v1/certificates`: `{participantId, targetId}`. Os IDs vêm dos seletores;
  o nome é recuperado no backend a partir do perfil do Identity, nunca do formulário.
- `DELETE /api/v1/certificates/{id}`: `204`, somente organizador/staff da mesma organização.
  Remove o certificado das consultas e invalida o código. Nova emissão retorna `201` com
  novo ID e código, se as regras de inscrição/presença continuarem satisfeitas.

O perfil é uma projeção local atualizada por `identity.user.updated`; não há consulta
direta ao banco do Identity. Além da inscrição e presença, a emissão valida publicação
e cancelamento. Não exige aguardar o término do evento/atividade.
Inelegibilidade retorna `409 application/problem+json`.

## Relatórios (RF11)

`GET /api/v1/reports/dashboard` exige organizer/staff pelo ForwardAuth e limita todas
as consultas ao `org_id` autenticado. Resposta:

```text
{
  overview: {totalEvents, publishedEvents, registrations, confirmedRegistrations,
    registeredUsers, activityRegistrations, capacity, occupiedSeats, reservedSeats,
    availableSeats, unlimitedEvents, occupancyRate, approvedPayments, revenue,
    grossRevenue, refunds, checkins, attendanceRate},
  trend: [{date, label, registrations, checkins}],  // 30 dias UTC, incluindo zeros
  targets: [{id, eventId, kind, title, status, startsAt, endsAt, active, capacity,
    occupied, reserved, available, registrations, confirmedRegistrations, waitlisted,
    checkins, occupancyRate, attendanceRate}],
  payments: {confirmed, declined, refunded, pending},
  generatedAt, lastProjectedAt, streamConnected, registrationsWithoutDate,
  timezone: "UTC", periodDays: 30
}
```

Atualização a cada 5 s; `Cache-Control: no-store`. Capacidade/disponibilidade de destinos
ilimitados são `null` nos detalhes. Totais de vagas consideram somente eventos
publicados com capacidade finita. Receita inclui cobranças de eventos e atividades,
com reembolsos integrais descontados; inscrição gratuita não é pagamento.
Veja as definições completas no [Reports](../../services/reports/README.md).
