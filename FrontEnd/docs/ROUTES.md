# Rotas do frontend

Todas as rotas protegidas redirecionam usuários não autenticados para `/login?redirect=...`. Perfis autenticados sem a função necessária recebem `/403`. A autorização do mock serve apenas para demonstração; a decisão definitiva deve ser repetida pelos serviços.

| Rota | Página / finalidade | Acesso | Serviços |
|---|---|---|---|
| `/` | Landing page e eventos em destaque | Público | Catalog |
| `/eventos` | Busca, filtros e catálogo | Público | Catalog |
| `/eventos/:eventId` | Detalhes e programação | Público | Catalog |
| `/atividades/:activityId` | Detalhes, vagas e inscrição | Público; login ao inscrever | Catalog, Registration |
| `/login` | Autenticação | Público | Identity |
| `/cadastro` | Cadastro de participante | Público | Identity |
| `/app` | Visão geral do participante | Participante | Registration, Notification, Certificates |
| `/app/inscricoes` | Histórico e cancelamento | Participante | Registration, Catalog |
| `/app/inscricoes/:registrationId` | Contexto de uma inscrição | Participante | Registration |
| `/app/pagamentos/:registrationId` | Checkout demonstrativo | Participante | Registration, Payment, Catalog |
| `/app/certificados` | Certificados e elegibilidade | Participante | Certificates |
| `/app/certificados/:certificateId` | Contexto de certificado | Participante | Certificates |
| `/app/notificacoes` | Central de mensagens | Participante | Notification |
| `/app/perfil` | Perfil (edição indisponível no Identity atual) | Participante | Identity |
| `/organizador` | Dashboard administrativo | Organizador | Reports, Catalog |
| `/organizador/eventos` | Gestão de eventos | Organizador | Catalog |
| `/organizador/eventos/novo` | Cadastro de evento | Organizador | Catalog |
| `/organizador/eventos/:eventId` | Dados do evento | Organizador da organização | Catalog |
| `/organizador/eventos/:eventId/editar` | Edição do evento | Organizador da organização | Catalog |
| `/organizador/eventos/:eventId/atividades` | Programação e atividades | Organizador da organização | Catalog |
| `/organizador/eventos/:eventId/atividades/nova` | Cadastro de atividade | Organizador da organização | Catalog |
| `/organizador/eventos/:eventId/inscricoes` | Inscritos do evento | Organizador da organização | Registration |
| `/organizador/inscricoes` | Todas as inscrições autorizadas | Organizador | Registration |
| `/organizador/checkin` | Seleção de evento/atividade para presença | Organizador | Catalog |
| `/organizador/checkin/:targetId` | Inscritos com nome/e-mail, validação assíncrona e presença | Organizador da organização | Checkin |
| `/organizador/pagamentos` | Pagamentos | Organizador | Payment |
| `/organizador/certificados` | Emissão e elegibilidade | Organizador | Certificates |
| `/organizador/relatorios` | Indicadores e gráficos | Organizador | Reports |
| `/403` | Acesso negado | Público | — |
| `*` | Página não encontrada | Público | — |
