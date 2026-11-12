# Simulações e cenários

Eventos, atividades e usuários não são fornecidos por fixtures da aplicação:
catálogo e autenticação são reais. Os demais adapters iniciam com dados vazios
e persistem o estado em `localStorage[eventhub:mock:v2]`. Ao simular uma
inscrição, uma cópia local da atividade é consultada no catálogo. As vagas
reais não são reservadas nem atualizadas; a listagem pública continua
mostrando os valores do catálogo.

Os controles demo na barra lateral permitem simular indisponibilidade, timeout
e falha de notificação, ou restaurar o estado local. A restauração preserva a
sessão atual e não apaga eventos no servidor. Os cenários afetam apenas os
adapters simulados, não o gateway ou o catálogo.

O navegador não simula concorrência distribuída, filas, webhooks ou transações
entre serviços. Pagamentos, indicadores e gráficos são demonstrativos.
