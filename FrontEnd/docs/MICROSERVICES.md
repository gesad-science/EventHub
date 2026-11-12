# Arquitetura de microsserviços

## Decisões existentes no material da equipe

O diagrama anexado define Traefik como API Gateway, RabbitMQ como broker assíncrono, autenticação OAuth/JWT, banco por serviço e um conjunto candidato de serviços. O navegador conversa somente via HTTP com o Gateway. Ele nunca se conecta ao RabbitMQ.

## Responsabilidades propostas

| Serviço | RFs | Responsabilidade e uso pelo frontend |
|---|---|---|
| Identity | RF01 | Login, cadastro, sessão, perfis e permissões. |
| Catalog | RF02–RF04 | Eventos, atividades, programação e consultas públicas. |
| Registration/Order | RF05–RF06 | Reserva, capacidade, lista de espera e cancelamento. É autoridade sobre vagas. |
| Payment | RF07 | Inicia e acompanha pagamentos fictícios; publica mudanças de estado. |
| Notification | RF08 | Mensagens decorrentes de operações. Falhas não revertem inscrição. |
| Check-in | RF09 | Presença e prevenção de duplicidade. |
| Certificates | RF10 | Elegibilidade, emissão e download. |
| Reports | RF11 | Projeções e indicadores, sem bloquear operações transacionais. |

As URLs e DTOs são contratos sugeridos pelo frontend e ainda precisam ser alinhados com cada equipe. O documento original do trabalho não obriga um serviço por requisito; esta decomposição segue o diagrama candidato fornecido.

## Fluxo pago

1. Frontend consulta Catalog via Gateway.
2. Registration cria reserva pendente com chave idempotente.
3. Payment cria o pagamento e retorna estado pendente.
4. O provedor simulado altera o estado do pagamento.
5. No backend real, Payment publica evento no RabbitMQ.
6. Registration confirma ou libera a reserva.
7. Notification comunica o resultado de forma desacoplada.
8. Reports atualiza sua projeção de modo eventual.

Atomicidade de capacidade, concorrência, Saga/compensação, Outbox, autenticação JWT, rastreamento e consistência distribuída pertencem ao backend.
