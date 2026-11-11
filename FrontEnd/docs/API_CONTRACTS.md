# Contratos REST propostos

Situação atual: todos os contratos possuem adapter mock funcional e adapter HTTP preparado. Nenhum endpoint real foi validado. Base: `{VITE_API_BASE_URL}`.

| Serviço | Método e URL | Finalidade | Request | Response | Códigos |
|---|---|---|---|---|---|
| Identity | `POST /api/auth/login` | Autenticar | `{email,password}` | `User` + sessão | 200, 401, 429, 503 |
| Identity | `POST /api/auth/register` | Criar participante | `{name,email,password}` | `User` | 201, 409, 422 |
| Identity | `GET /api/users/me` | Perfil atual | — | `User` | 200, 401 |
| Identity | `PUT /api/users/me` | Atualizar perfil | `Partial<User>` | `User` | 200, 401, 422 |
| Catalog | `GET /api/events` | Catálogo e filtros | query `q,category,modality,page` | `Event[]` | 200, 503 |
| Catalog | `GET /api/events/{id}` | Evento | path `id` | `Event` | 200, 404 |
| Catalog | `POST /api/events` | Criar evento | `EventInput` | `Event` | 201, 403, 422 |
| Catalog | `PUT /api/events/{id}` | Editar evento | `EventInput` | `Event` | 200, 403, 404 |
| Catalog | `POST /api/events/{id}/publish` | Publicar | — | `Event` | 200, 403, 409 |
| Catalog | `POST /api/events/{id}/cancel` | Cancelar | — | `Event` | 200, 403, 409 |
| Catalog | `GET /api/events/{id}/activities` | Programação | path `id` | `Activity[]` | 200, 404 |
| Catalog | `GET /api/activities/{id}` | Atividade | path `id` | `Activity` | 200, 404 |
| Catalog | `POST /api/events/{id}/activities` | Criar atividade | `ActivityInput` | `Activity` | 201, 403, 422 |
| Catalog | `PUT /api/activities/{id}` | Editar atividade | `ActivityInput` | `Activity` | 200, 403, 422 |
| Registration | `POST /api/registrations` | Reservar vaga | `{activityId,idempotencyKey}` + header | `Registration` | 201, 401, 409, 422, 503 |
| Registration | `GET /api/registrations/me` | Inscrições próprias | — | `Registration[]` | 200, 401 |
| Registration | `GET /api/registrations/{id}` | Detalhe | path `id` | `Registration` | 200, 403, 404 |
| Registration | `GET /api/events/{id}/registrations` | Inscritos | filtros | `Registration[]` | 200, 403 |
| Registration | `POST /api/registrations/{id}/cancel` | Cancelar/liberar vaga | path `id` | `Registration` | 200, 409, 422 |
| Payment | `POST /api/payments` | Iniciar pagamento | `{registrationId}` | `Payment` | 201, 409, 422 |
| Payment | `GET /api/payments/{id}` | Consultar estado | path `id` | `Payment` | 200, 404, 503 |
| Payment | `GET /api/registrations/{id}/payments` | Pagamento da reserva | path `id` | `Payment` | 200, 404 |
| Notification | `GET /api/notifications/me` | Mensagens | paginação | `Notification[]` | 200, 401, 503 |
| Notification | `PATCH /api/notifications/{id}/read` | Marcar lida | — | `Notification` | 200, 404 |
| Check-in | `POST /api/checkins` | Registrar presença | `{registrationId}` | `Registration` | 201, 403, 409, 422 |
| Check-in | `GET /api/activities/{id}/checkins` | Presenças | path `id` | `Checkin[]` | 200, 403 |
| Certificates | `GET /api/certificates/me` | Elegibilidade própria | — | `Certificate[]` | 200, 401 |
| Certificates | `GET /api/certificates/{id}` | Certificado | path `id` | `Certificate` | 200, 403, 404, 422 |
| Certificates | `GET /api/certificates/{id}/download` | Arquivo | path `id` | PDF/binário | 200, 403, 422 |
| Reports | `GET /api/reports/overview` | KPIs | `eventId,from,to` | `DashboardMetrics` | 200, 403, 503 |
| Reports | `GET /api/reports/registrations` | Série de inscrições | filtros | série | 200, 403 |
| Reports | `GET /api/reports/occupancy` | Ocupação | filtros | série | 200, 403 |
| Reports | `GET /api/reports/payments` | Pagamentos/receita | filtros | série | 200, 403 |
| Reports | `GET /api/reports/attendance` | Comparecimento | filtros | série | 200, 403 |

## Exemplo de inscrição

```json
{
  "activityId": "activity-3",
  "idempotencyKey": "01HTZ..."
}
```

```json
{
  "id": "reg-105",
  "participantId": "user-42",
  "activityId": "activity-3",
  "status": "pending_payment",
  "createdAt": "2026-05-10T14:00:00Z",
  "expiresAt": "2026-05-10T14:15:00Z"
}
```

## Interfaces

As definições canônicas estão em `src/types/domain.ts` e `src/services/contracts/index.ts`. Enums internos são deliberadamente independentes dos DTOs externos; adaptações devem ocorrer em `src/services/http`.
