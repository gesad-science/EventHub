# EventHub — Microserviço de Catálogo

Eventos (RF02), Programação (RF03) e Consulta/Busca (RF04). FastAPI + SQLAlchemy 2 + PostgreSQL 16.

## Executar
    docker compose up --build
- API: http://localhost:8000 — Swagger: http://localhost:8000/docs
- Postgres próprio do serviço: localhost:5433 (user/senha/db: `catalog`)

## Endpoints
**Organizador** (header `X-Organization-Id`, a ser injetado pelo gateway/identidade)
- `POST /api/v1/events` · `GET /api/v1/events` · `GET|PATCH /api/v1/events/{id}`
- `POST /api/v1/events/{id}/publish` · `POST /api/v1/events/{id}/cancel`
- `POST|GET /api/v1/events/{id}/activities`
- `GET|PATCH|DELETE /api/v1/activities/{id}` · `POST /api/v1/activities/{id}/cancel`

**Público**
- `GET /api/v1/public/events?q=&city=&modality=&starts_from=&starts_until=&page=&size=`
- `GET /api/v1/public/events/{id|slug}`
- `GET /api/v1/public/events/{id|slug}/activities?type=&day=&location=&only_available=`
- `GET /api/v1/public/activities/{id}`

**Interno** (serviço de Inscrições)
- `POST /internal/activities/{id}/seats/reserve|release` — atualização atômica, sem overbooking

## Regras principais
- Evento: DRAFT → PUBLISHED → CANCELLED. Publicar exige descrição e local/URL conforme modalidade.
- Cancelar evento cancela suas atividades em cascata.
- Atividade deve estar dentro do período do evento; `capacity` nulo = ilimitado.
- `registration_status`: OPEN, NOT_OPEN_YET, CLOSED, SOLD_OUT, NOT_REQUIRED, CANCELLED.

## Próximos passos sugeridos
Alembic para migrações, autenticação JWT real, eventos de domínio (broker) em publish/cancel, testes com Postgres (testcontainers).
