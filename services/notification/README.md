# Notification — e-mails (RF08 / RN05)

Serviço Python/FastAPI com banco PostgreSQL próprio (`notification`). Recebe ações
pelo RabbitMQ, mantém projeções de perfis, destinos e inscrições e envia e-mails
SMTP ao **Mailpit local**. Não acessa bancos nem APIs dos serviços de origem.
Não há envio de e-mails reais para a internet.

## Ações notificadas

| Evento | E-mail |
|---|---|
| `registration.confirmed` | Inscrição confirmada, em evento ou atividade |
| `registration.cancelled/expired/declined` | Cancelamento, expiração da reserva ou inscrição não confirmada |
| `registration.waitlisted/promoted` | Lista de espera / vaga disponível, sem anunciar confirmação prematura |
| `registration.payment.requested` | Pagamento pendente, com valor e link do checkout (`checkoutUrl`), sem confirmar a inscrição |
| `payment.confirmed/declined/refunded` | Aprovação, recusa ou reembolso integral |
| `attendance.checked_in` | Presença registrada |
| `certificate.issued/deleted` | Certificado disponível / removido e código invalidado |
| `catalog.event.cancelled` | Cancelamento para participantes inscritos, uma vez por pessoa, mesmo com atividades |

Os e-mails têm versões texto e HTML em português, nome e endereço reais projetados
do Identity, título do destino e links para inscrições/certificados. Um certificado
emitido inclui o link público de validação. Exclusão e reemissão geram avisos distintos.
Pagamentos não são estimados nem simulados pelo serviço. Os valores chegam em
centavos (`amountCents`), como o Payment publica: `registration.payment.requested`
(Registration, depois de criar a cobrança) traz `registrationId`, `participantId`,
`eventId`, `targetId`, `amountCents`, `currency` e `checkoutUrl`; `payment.*` traz
`paymentId`, `registrationId`, `amountCents` e `currency`.

## Histórico, ordenação e deduplicação

- A primeira migração grava `notification_settings.notify_since` com o horário UTC
  do banco. Esse limite é persistente e **não muda em reinícios**.
- Ações anteriores ao limite só reconstroem dados; não geram e-mails antigos.
  Snapshots `registration.updated`, `identity.user.updated` e atualizações do Catalog
  não geram avisos de confirmação. Ações novas acumuladas durante uma parada são enviadas.
- `eventId` é deduplicado pela inbox (`processed_events`). Inbox, projeções e pedidos
  de envio são gravados na **mesma transação**, antes do ACK ao RabbitMQ.
- A fila `notifications` também tem chave única de negócio: inscrição/ação,
  pagamento/estado, certificado/ação, presença por participante/destino e cancelamento
  por evento/participante. Reentregas com um novo `eventId` não duplicam o mesmo aviso.
- Projeções respeitam timestamps. Mensagens que chegam antes do perfil, inscrição
  ou título ficam em `waiting`, com motivo e nova tentativa em cinco segundos.
  Não são descartadas nem enviadas a endereços fictícios.
- O cancelamento de evento considera inscrições recebidas antes ou depois do aviso,
  excluindo quem já havia cancelado antes e inscrições criadas depois. O horário da
  ação de cancelamento fica separado do horário de replay do status.
- Em instalação nova, os bindings são importados antes do boot dos serviços;
  Identity, Catalog e Registration republicam snapshots. Em cluster existente,
  `make up` também reinicia os publicadores. A fila anterior é consumida sem purge.

## SMTP, falhas e limites

O worker de envio escolhe um pedido com `FOR UPDATE SKIP LOCKED`. O lock permanece
durante a chamada SMTP (timeout de cinco segundos), impedindo duas réplicas de enviar
o mesmo pedido simultaneamente. O sucesso é persistido somente após aceitação SMTP.

Falhas SMTP registram `attempts`, `last_error`, `status=retry` e `next_attempt_at`.
O backoff começa em dois segundos e cresce até cinco minutos, sem descartar o e-mail.
Reiniciar o serviço não perde tentativas nem pedidos. Falhas de contrato no consumidor
usam o delivery-limit 5 e a DLQ `q.notification.dlq`; falhas SMTP **não** esgotam esse
limite porque a mensagem já está salva no banco. Logs não imprimem o corpo nem o
endereço do destinatário durante a entrega.
O consumidor verifica o banco antes de reconectar ao broker para não esgotar o
delivery-limit com reentregas rápidas durante uma indisponibilidade do PostgreSQL.

**Limite do SMTP:** não existe transação distribuída entre SMTP e PostgreSQL.
Se o SMTP aceitar o e-mail e o processo cair antes do commit, uma tentativa posterior
pode reenviá-lo. O `Message-ID` é estável, mas Mailpit/SMTP não garante deduplicação
por esse header. A garantia é entrega pelo menos uma vez com deduplicação normal
da inbox/fila — não “exactly once” ponta a ponta. Aceitação SMTP também não prova leitura
ou entrega final em uma caixa externa.

Mailpit usa SQLite em PVC, uma réplica e estratégia `Recreate`; os últimos 5.000
e-mails ficam disponíveis para inspeção. Somente o Traefik expõe NodePort. A caixa
Mailpit é administrativa, acessível por port-forward, e não tem rota pública de dados.

## Executar e verificar

```bash
make up
make test-notification
make smoke-notification
make mailpit-ui
# Abrir http://localhost:8025
```

O smoke faz cadastro/inscrição/check-in/certificados reais pelo gateway, verifica
duplicatas, pagamento aprovado/recusado/reembolsado e cancelamento. Também pausa
Notification e Mailpit e confirma a entrega após recuperação e reinício. **Não o
execute durante uso compartilhado sem combinar essas interrupções.** O teste restaura
as réplicas originais; contas, eventos cancelados e e-mails próprios permanecem.
Nenhuma caixa/fila de terceiros é apagada. Os testes Python usam as migrações reais
num schema temporário e SMTP controlado; removem apenas esse schema ao final.

API operacional: `/health`, `/health/ready`; pelo gateway, `/health/notification`.
OpenAPI: `/notification/openapi.json`, Swagger: `/notification/docs`.
Readiness verifica o banco e os workers; `streamConnected` informa a conexão com o
broker. Uma falha SMTP não retira a API do ar nem bloqueia os serviços de negócio.
Não existe endpoint público para disparar e-mails arbitrários ou listar destinatários.
O centro de notificações do frontend continua sendo uma demonstração separada;
este serviço implementa o canal **e-mail**, não uma inbox web.

Configuração por ambiente:

- `DATABASE_URL`, `RABBITMQ_HOST`, `RABBITMQ_AMQP_PORT`, `RABBITMQ_USER`, `RABBITMQ_PASSWORD`.
- `SMTP_HOST=mailpit`, `SMTP_PORT=1025`, `SMTP_TIMEOUT_SECONDS=5`,
  `SMTP_FROM=noreply@eventhub.local`.
- `PUBLIC_APP_URL=http://localhost:8443`, `PUBLIC_GATEWAY_URL=http://localhost:8080`:
  ajuste para o endereço público usado por quem recebe os e-mails.
- `WORKER_POLL_SECONDS=0.5`.

A integração foi deliberadamente configurada para SMTP local sem autenticação/TLS,
não para um provedor externo. Uma implantação externa exige configurar TLS,
credenciais, gestão de bounces e políticas de remetente antes de habilitar envio real.
