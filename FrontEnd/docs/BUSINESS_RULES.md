# Regras de inscrições

Registration é a autoridade de vagas; Catalog mantém a projeção recebida pelo
RabbitMQ. Confirmadas ocupam vagas, pendentes reservam vagas por 15 minutos.
Capacidade inclui ocupação e reservas para impedir overbooking.

Inscrição no evento não inscreve em atividades. Inscrição em atividade cria
também a inscrição no evento, atomicamente, se ainda não existir. Uma falha
em qualquer capacidade reverte toda a operação.

Evento e atividade têm preços independentes. Até o Payment existir, pagamentos
não são confirmados nem simulados. A atividade fica pendente se seu pagamento
ou o pagamento do evento for necessário. A expiração da inscrição no evento
expira também as atividades pendentes dependentes.

Cancelar a inscrição no evento cancela as atividades e libera vagas; cancelar
uma atividade mantém o evento. Cancelar um evento pela organização cancela as
inscrições associadas.

O total ocupado configurado pelo organizador inclui confirmações e vagas
externas. Nunca pode ser menor que as confirmações. Alterações de ocupação
não criam inscrições fictícias para usuários.

O gateway valida JWT, Registration restringe inscrição a participantes e
consulta/cancelamento ao dono; gestão de vagas e inscritos exige a organização
correta. Idempotency-Key deve ser reutilizada para repetir uma mesma operação,
mas não pode ser usada para destinos diferentes.
