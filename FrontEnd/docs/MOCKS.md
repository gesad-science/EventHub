# Serviços ainda não implementados

Catálogo, identidade e inscrições são reais, sem store de inscrições no
localStorage. Os controles demo afetam apenas os placeholders de serviços
ausentes; restaurá-los não apaga inscrições ou eventos no servidor.

Payment não aprova pagamentos no navegador. Inscrições pagas ficam pendentes
por 15 minutos no Registration e depois expiram, liberando vagas.
O contrato de ordens e resultados via RabbitMQ já está implementado no
Registration; testes de integração publicam mensagens diretamente, sem criar
um serviço Payment ou endpoint fictício.

Notificações e certificados iniciam vazios. Check-in e download de certificado
sem backend retornam erro explícito de funcionalidade não implementada.
Indicadores de eventos, inscrições e ocupação consultam dados reais;
séries temporais continuam vazias.
