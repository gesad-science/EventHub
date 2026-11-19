# Reports (RF11)

Serviço Python/FastAPI que mantém uma projeção CQRS em um banco PostgreSQL exclusivo
(`reports`). Não consulta bancos ou APIs internos dos outros serviços. O consumidor
recebe os dados pelo RabbitMQ (`q.reports`, binding `#`) e agrega uma visão consistente
por organização em uma transação de leitura `REPEATABLE READ`.

## API e autorização

- `GET /api/v1/reports/dashboard`: indicadores, série diária, destinos e pagamentos.
- `GET /health`, `/health/ready`: processo e conexão com o banco.
- OpenAPI/Swagger: `/reports/openapi.json`, `/reports/docs`.

O Traefik remove headers de identidade recebidos do cliente e aplica
`jwt-auth-organizer` (ForwardAuth do auth-verifier). O serviço também exige papel
`organizer` ou `staff` e um `X-Org-Id` válido. Todas as consultas são limitadas à
organização autenticada; não existe parâmetro para escolher uma organização alheia.
Erros usam `application/problem+json`; falhas de banco retornam 503.

## Indicadores

`overview` contém:

- Eventos totais e publicados; pedidos de inscrição em eventos (todos os estados),
  inscrições confirmadas e participantes distintos confirmados.
- `activityRegistrations`: pedidos em atividades, separados dos eventos para não
  contar novamente a inscrição do participante no evento pai.
- `activityConfirmedRegistrations` e `activityCheckins`: confirmações e presenças
  das atividades, sem misturá-las às métricas dos eventos.
- `certificates`: certificados de eventos e atividades emitidos e não removidos,
  deduplicados por `certificateId`. Uma reemissão após remoção tem outro ID.
  Remoções são terminais para o mesmo ID, mesmo se a emissão chegar depois.
- Capacidade, ocupadas, reservadas, disponíveis e taxa de ocupação dos **eventos
  publicados com capacidade finita**. Ocupadas incluem a ocupação inicial configurada
  pelo organizador. Disponíveis = capacidade − ocupadas − reservadas.
- Reservas incluem inscrições pagas ainda pendentes; não equivalem a receita.
  `registration.seats.changed.pendingPayment` complementa o contador público de reservas.
  O Registration publica vagas na mesma transação da inscrição, inclusive gratuita
  ou pendente de pagamento, e republica os snapshots existentes no boot.
- Eventos ilimitados são contados em `unlimitedEvents`, mas não entram no denominador
  da taxa. Taxas sem denominador são 0.
- Presenças de evento com inscrição atualmente confirmada, deduplicadas por
  participante/destino. Comparecimento = presenças / inscrições confirmadas.
  Presenças de atividades permanecem independentes e são mostradas por destino.
- Receita bruta, reembolsos confirmados e receita líquida. A receita inclui cobranças
  de eventos e atividades, mas cada `paymentId` é contado uma única vez.

`targets` detalha cada evento/atividade com vagas, inscrições por estado, espera,
comparecimento e certificados não removidos. Destinos cancelados são marcados inativos e não entram na capacidade
geral; destinos excluídos não aparecem. Os totais de inscrições e pagamentos preservam
o histórico mesmo após cancelamento. Cancelar uma inscrição não simula reembolso.

`trend` sempre possui 30 dias, incluindo hoje, em **UTC** e com zeros nos dias vazios.
Conta pedidos de inscrição em eventos pela data original `createdAt` (não pela data
de replay) e presenças pela data do check-in, desde que a inscrição continue confirmada.
Inscrições legadas sem data aparecem nos totais e em `registrationsWithoutDate`, mas
não são atribuídas artificialmente à série diária. O replay do Registration publica
`createdAt` para preencher esses dados de registros existentes.

## Contratos consumidos

Envelope: `{eventId, type, version: 1, occurredAt, traceparent, payload}`.

| Tipo | Campos usados |
|---|---|
| `catalog.event.created/updated/published/cancelled/deleted` | `event.{id, organization_id, title, status, starts_at, ends_at, updated_at, capacity, seats_taken, seats_reserved}` |
| `catalog.activity.created/updated/published/cancelled/deleted` | `activity.{id, event_id, ...}`, `organizationId` |
| `registration.updated/created/confirmed/cancelled/expired/declined/waitlisted/promoted` | `id, participantId, eventId, activityId, kind, status, createdAt` |
| `registration.seats.changed` | `targetId, capacity, occupied, reserved, pendingPayment, revision` |
| `registration.payment.requested` | `registrationId, amountCents, currency: "BRL"` (cobrança criada, aguardando o participante) |
| `payment.confirmed/declined/refunded` | `paymentId, registrationId, amountCents, currency: "BRL"` |
| `attendance.checked_in` | `participantId, targetId, checkedInAt` |
| `certificate.issued/deleted` | `certificateId, participantId, targetId, organizationId, issuedAt` |

Valores chegam em centavos (`amountCents`), como o Payment publica, e são projetados
em reais. O Reports não estima receita pelo preço das inscrições: sem eventos do
Payment, a receita é zero. O contrato de `payment.refunded`
representa reembolso **integral** e deve repetir o valor original; reembolsos parciais
precisariam de um contrato próprio antes de serem integrados. Um reembolso recebido
antes da confirmação é preservado, sem receita líquida nem regressão posterior.
Reutilizar `paymentId` com outro valor/inscrição é erro e vai para retry/DLQ.

Contratos legados do catálogo sem `updated_at` usam o `occurredAt` do envelope como
versão. Presenças aceitam os aliases antigos `userId`, `activityId` e `eventId`, e
`occurredAt` quando não há `checkedInAt`. Inscrição sem `kind` o deriva de `activityId`.
Tipos não utilizados são ignorados sem alterar os indicadores.

## Atualização, persistência e falhas

- Consumidor contínuo com prefetch 100. Inbox e projeção são confirmadas na mesma
  transação antes do ACK. `eventId` duplicado não altera os resultados.
- Snapshots de catálogo e inscrições respeitam versões; vagas usam `revision`.
  O Catalog não sobrescreve contadores mais novos do Registration. Eventos podem
  chegar fora de ordem: os joins passam a considerá-los quando os demais dados chegam.
- Reinícios e múltiplas réplicas usam o mesmo banco durável e a fila quorum.
  Falhas são registradas, reenviadas e limitadas pela DLQ `q.reports.dlq` (5 entregas).
- O frontend consulta o endpoint a cada **5 segundos**, sem cache HTTP (`no-store`).
  `generatedAt`, `lastProjectedAt` e `streamConnected` tornam visível a atualização.
  Broker indisponível: as consultas continuam com a última projeção e um aviso na UI.
- Redis/Valkey não é necessário neste recorte: índices e projeções locais evitam
  fan-out HTTP e reduzem custo sem introduzir invalidação e outra dependência.
- O Alembic aplica o schema com advisory lock antes da API/consumidor.
  A fila existente preserva o histórico anterior à implantação. Catalog e Registration
  também publicam snapshots no boot. Para desastre com perda do banco **e** mensagens
  já confirmadas, restaure backup ou republique os eventos dos outboxes de origem;
  o serviço não tenta reconstruir dados acessando bancos alheios.

## Executar e validar

```bash
make up
make test-reports
make smoke-reports
```

### Recuperar uma implantação antiga

Depois de reconstruir a imagem e reiniciar o Reports, execute `make replay-reports`.
O comando reenvia os envelopes originais de emissão/remoção preservados no outbox
do Certificates (eventos antes ignorados) e recupera as mensagens de `q.reports.dlq`
(por exemplo, pagamentos recusados pelo contrato antigo `amount` em vez de `amountCents`).
Cada serviço acessa apenas seu próprio banco. O replay usa o exchange padrão,
diretamente para **q.reports**, sem repetir e-mails, pagamentos ou outras ações.
Mensagens da DLQ só são confirmadas após publisher confirm; `eventId` e IDs de
negócio preservados tornam a operação repetível sem duplicar indicadores.
Confira os logs e a DLQ após o consumo: contratos ainda inválidos voltam para a DLQ.
Esse comando não substitui backup nem reconstrói outboxes já apagados.

Se testes antigos publicaram pagamentos sintéticos no exchange global, use,
**após conferir e autorizar a limpeza**, `make reconcile-reports-payments`.
O comando lê apenas os IDs de cobranças no próprio Payment e remove da projeção do
Reports os pagamentos ausentes dessa lista, anteriores à captura. Não altera o
Payment nem os demais indicadores e preserva a inbox. Execute com as operações
de pagamento pausadas; não use se o banco de origem estiver incompleto/restaurando.
Os smokes direcionam comandos/resultados sintéticos apenas às filas dos serviços
sob teste para não inventar receita nem gerar mensagens inválidas no Reports.

O smoke cria organizações e participantes próprios, eventos e atividades reais,
inscrições, check-in de evento/atividade e emissão/remoção/reemissão de certificado
pelo gateway. Verifica isolamento, atualização de vagas, série UTC, duplicatas,
persistência após reiniciar Reports e receita líquida. Aprovação, recusa e estorno
passam pelo Payment real (checkout do provedor simulado); só a
reentrega duplicada é publicada pelo smoke. Payment e Fake Provider são obrigatórios;
o smoke falha explicitamente se não estiverem disponíveis.
Os eventos de teste são cancelados ao final; contas e histórico permanecem.
Não execute esse smoke durante uso compartilhado sem combinar o reinício do Reports.

Os testes Python usam as migrações reais num schema temporário do banco Reports,
apagado ao final. Configuração: `DATABASE_URL`, `RABBITMQ_HOST`,
`RABBITMQ_AMQP_PORT`, `RABBITMQ_USER`, `RABBITMQ_PASSWORD`,
`MESSAGING_ENABLED` e `CONSUMER_POLL_SECONDS` (0,1 s).
