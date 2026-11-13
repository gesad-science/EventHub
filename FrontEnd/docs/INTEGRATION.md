# Integração

O navegador usa a mesma origem do Vite. O proxy encaminha `/auth` e `/api/v1`
ao Traefik em `http://127.0.0.1:8080`; sobrescreva com
`EVENTHUB_GATEWAY_URL` ao iniciar o Vite. Veja a sequência de inicialização e
credenciais de demonstração no [README](../README.md).

O adapter de identidade chama login e perfil reais e armazena o JWT na aba.
O cliente HTTP envia o bearer token; o Traefik usa ForwardAuth e o
auth-verifier para validar rotas protegidas. O catálogo expõe consultas
públicas e gestão autenticada com autorização por organização. Os adapters
validam e convertem os DTOs para os tipos usados nas telas.
No cadastro público, o organizador informa o nome de uma nova organização;
Identity cria ambos atomicamente e emite o `org_id` no JWT após o login.
Não há aprovação nem cadastro em uma organização existente neste protótipo.

Registration é real e usa PostgreSQL próprio, snapshots de eventos e atividades,
outbox e deduplicação de eventos. O Catalog recebe `registration.seats.changed`
e aplica somente revisões mais novas. Inscrições nunca chamam rotas internas de
vagas no Catalog; essas rotas foram removidas. Gratuitas publicam
`registration.catalog.requested` e aguardam `catalog.registration.accepted`
correlacionado para confirmar. Pagas chamam `POST /payments` (HTTP, timeout de
2 s e circuit breaker), devolvem o `checkoutUrl` e somente após `payment.confirmed`
iniciam esse protocolo com o Catalog. Payment indisponível responde 503 e libera a vaga.
Negação, expiração e cancelamento liberam vagas. Aprovação após expiração tenta
recuperar a vaga respeitando FIFO; sem vaga, ou após cancelamento, solicita
reembolso. Lista de espera FIFO e promoções são persistidas no Registration.

O Catalog usa tabelas de comando e consulta distintas (`catalog_read`) no próprio
banco, com projeção assíncrona pelos eventos CRUD. A consulta pública não lê os
modelos de comando. Reservas de pagamento não aparecem nas vagas públicas até
aprovação, embora já bloqueiem capacidade no Registration.

Os adapters HTTP propostos e os mocks antigos de inscrição/pagamento foram
removidos. Inscrições pagas usam o checkout do Payment. Certificates é real: o participante lista e baixa a imagem PNG
(`/api/v1/certificates/me` e `/{id}/image`) e o organizador lista os da organização
(`/managed`). Na tela **Certificados** do organizador, **Emitir certificado**
consulta `/targets` e `/targets/{targetId}/participants` e oferece seletores de evento,
atividade opcional e participante (nome/e-mail). O último seletor inclui apenas
inscritos confirmados com check-in no destino. Não há entrada manual de IDs.
O `POST /api/v1/certificates` envia apenas `participantId` e `targetId`; o nome vem
da projeção do Identity no backend, alimentada por `identity.user.updated`.
O botão **Certificado** também aparece por participante nas listas de inscritos.
Os motivos de inelegibilidade ficam visíveis no formulário ou na linha.
A emissão exige inscrição confirmada e presença registrada, mas não exige aguardar o término; o
frontend não aprova nem simula elegibilidade.
Checkin também é real: as listas de eventos e atividades abrem
`/organizador/checkin/:targetId`, consultando o roster por destino com nome,
e-mail e estado real. O pedido retorna 202 e permanece **Validando** até o
Catalog responder pelo broker e o serviço Go persistir a presença no CouchDB.
Recusas aparecem na linha; inscrições não confirmadas não permitem check-in.
Perfis, inscrições e destinos são projeções locais; não há banco compartilhado
nem chamada HTTP entre esses serviços. Presenças de evento e atividade são
independentes, sem confirmação fictícia. O mock antigo de check-in foi removido.

Reports é real: Dashboard e Relatórios compartilham a consulta
`GET /api/v1/reports/dashboard` e a atualizam a cada 5 segundos. O backend usa
projeções locais alimentadas pelo RabbitMQ de Catalog, Registration, Checkin e
contratos Payment, sem acesso cruzado a bancos. O frontend não calcula indicadores
consultando outros serviços nem usa percentuais fictícios.
A tela mostra indisponibilidade da API e avisa quando o consumidor perde conexão.
Os e-mails são enviados pelo [Notification Python](../../services/notification/README.md)
ao Mailpit a partir das ações reais no broker. O centro de notificações web ainda é
uma demonstração separada; não é a caixa de e-mails do serviço.
Inscrições e presenças principais são de eventos; atividades aparecem por destino.
Receita é líquida de reembolsos confirmados e a série tem 30 dias em UTC.
Outros serviços ausentes exibem placeholders explícitos ou estados
vazios. Indicadores de inscrições e ocupação usam dados reais; séries temporais
ainda não possuem backend e começam vazias.

O proxy de desenvolvimento não faz parte do build. Em produção é necessário
um proxy reverso para os mesmos caminhos ou configurar CORS ao usar uma origem
distinta em `VITE_API_BASE_URL`. O armazenamento do token no navegador não é
equivalente a um cookie HttpOnly; esta configuração não é uma solução de
segurança de produção.
