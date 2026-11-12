# Contratos usados pelo frontend

Os endpoints abaixo são acessados pelo gateway. O contrato completo do catálogo
está em `/api/v1/docs` quando o ambiente estiver em execução.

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

O catálogo utiliza campos em `snake_case`, datas ISO com fuso, modalidades
`PRESENCIAL`, `ONLINE` e `HIBRIDO` e capacidade eventualmente nula
(ilimitada). O adapter traduz esses valores para o domínio interno. As rotas
de gestão requerem JWT e autorização da organização. O Identity não possui
endpoint de edição de perfil nesta integração.

O cadastro de organizador é público e cria uma organização própria; não aceita
associação a uma organização existente nem permite escolher outros papéis. A
criação da conta e da organização é atômica.

Os contratos dos outros serviços são experimentais: no modo padrão, as ações
são executadas localmente e não são chamadas REST reais.
