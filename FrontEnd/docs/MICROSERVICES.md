# Arquitetura de microsserviços

## Decisões existentes no material da equipe

O diagrama anexado define Traefik como API Gateway, RabbitMQ como broker assíncrono, autenticação OAuth/JWT, banco por serviço e um conjunto candidato de serviços. O navegador conversa somente via HTTP com o Gateway. Ele nunca se conecta ao RabbitMQ.

## Responsabilidades propostas

| Serviço | RFs | Responsabilidade e uso pelo frontend |
|---|---|---|
| Identity | RF01 | Login, cadastro, sessão, perfis e permissões. |
| Catalog | RF02–RF04 | Eventos, atividades, programação e consultas públicas. |
| Registration/Order | RF05–RF06 | Reserva, capacidade, lista de espera e cancelamento. É autoridade sobre vagas. |
| Payment | RF07 | Ainda não implementado; futuramente iniciará cobranças e publicará resultados. |
| Notification | RF08 | Mensagens decorrentes de operações. Falhas não revertem inscrição. |
| Check-in | RF09 | Presença e prevenção de duplicidade. |
| Certificates | RF10 | Elegibilidade, emissão e download. |
| Reports | RF11 | Projeções e indicadores, sem bloquear operações transacionais. |

Identity, Catalog, Registration e Certificates já são acessados pelo frontend. Registration
controla capacidade em PostgreSQL, publica outbox e recebe snapshots do Catalog.
Catalog aplica projeções de vagas com deduplicação e revisão crescente e separa
comandos e consultas em tabelas CQRS. Inscrições gratuitas só confirmam após
resposta do Catalog. Lista de espera FIFO e promoção automática são persistidas.
Os demais serviços não estão implementados. Abaixo está o fluxo pago futuro;
na entrega atual as reservas pagas ficam pendentes por 15 minutos e expiram,
sem aprovação fictícia.

## Fluxo pago

1. Frontend consulta Catalog via Gateway.
2. Registration cria reserva pendente com chave idempotente.
3. Registration publica `registration.payment.requested` no RabbitMQ.
4. O futuro Payment consome a ordem e integra o provedor.
5. Payment publica `payment.confirmed` ou `payment.declined`.
6. Na aprovação, Registration publica `registration.catalog.requested`.
7. Catalog valida o destino, atualiza sua projeção e responde pelo broker.
8. Registration confirma somente após `catalog.registration.accepted`
   correlacionado; na negação/expiração libera a reserva.
9. Notification comunica o resultado de forma desacoplada.
10. Reports atualiza sua projeção de modo eventual.

Não há chamada HTTP entre Registration e Payment neste contrato. Pagamento
antes da aprovação não modifica a projeção do Catalog. Resultado aprovado após
expiração tenta recuperar a vaga respeitando a fila; sem vaga, após cancelamento
ou para pagamento adicional, solicita reembolso.

Atomicidade de capacidade, concorrência, Saga/compensação, Outbox, autenticação JWT, rastreamento e consistência distribuída pertencem ao backend.
