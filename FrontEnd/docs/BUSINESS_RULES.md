# Regras de inscrições

Registration é a autoridade de vagas; Catalog mantém a projeção recebida pelo
RabbitMQ. Confirmadas e `pending_catalog` ocupam vagas; `pending_payment`
reserva vagas por 15 minutos. Pedidos ao Catalog também têm prazo de 15 minutos.
Capacidade inclui ocupação e reservas para impedir overbooking.

Inscrição no evento não inscreve em atividades. Inscrição em atividade cria
também a inscrição no evento, atomicamente, se ainda não existir. Uma falha
em qualquer capacidade reverte toda a operação, salvo quando a lista de espera
está habilitada: nesse caso, enfileira somente o destino, sem criar o evento pai.

Inscrições gratuitas só confirmam após resposta correlacionada do Catalog.
Inscrições pagas só notificam o Catalog após aprovação pelo broker. Reservas
de pagamento são privadas do Registration; a disponibilidade pública é uma
projeção e pode incluir vagas já reservadas.

`waitlist_enabled` habilita FIFO persistente por evento/atividade. A espera não
reserva nem inicia pagamento. Liberar uma vaga promove automaticamente o primeiro
da fila; novos pedidos não ultrapassam quem espera no mesmo destino. Uma atividade
aguarda também a vaga/inscrição no evento pai.

Evento e atividade têm preços independentes. Até o Payment existir, pagamentos
não são confirmados nem simulados. A atividade fica pendente se seu pagamento
ou o pagamento do evento for necessário. A expiração da inscrição no evento
expira também as atividades pendentes dependentes.

Cancelar a inscrição no evento cancela as atividades e libera vagas; cancelar
uma atividade mantém o evento. Cancelar um evento pela organização cancela as
inscrições associadas. O participante só pode cancelar antes do início do destino.
Pagamento aprovado após expiração recupera a vaga se ainda disponível,
respeitando a prioridade da fila e as regras do destino, e aguarda confirmação
do Catalog. Sem vaga ou após cancelamento, solicita reembolso sem reativar.

O total ocupado configurado pelo organizador inclui confirmações e vagas
externas e pedidos em `pending_catalog`. Nunca pode ser menor que as inscrições
já autorizadas. Alterações de ocupação
não criam inscrições fictícias para usuários.

O gateway valida JWT, Registration restringe inscrição a participantes e
consulta/cancelamento ao dono; gestão de vagas e inscritos exige a organização
correta. Idempotency-Key deve ser reutilizada para repetir uma mesma operação,
mas não pode ser usada para destinos diferentes.
