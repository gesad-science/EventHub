# Serviços ainda não implementados

Catálogo, identidade e inscrições são reais, sem store de inscrições no
localStorage. Os controles demo afetam apenas os placeholders de serviços
ausentes; restaurá-los não apaga inscrições ou eventos no servidor.

Payment não aprova pagamentos no navegador: a tela de pagamento leva ao
checkout do provedor simulado (`4242…` aprova, `1111…` recusa), e o resultado
chega ao Registration pelo RabbitMQ. Sem pagamento, a inscrição expira em 15
minutos e libera a vaga.

Notificações e certificados iniciam vazios. Check-in e download de certificado
sem backend retornam erro explícito de funcionalidade não implementada.
Indicadores de eventos, inscrições e ocupação consultam dados reais;
séries temporais continuam vazias.
