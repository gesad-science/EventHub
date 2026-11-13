# EventHub — frontend

Aplicação React/Vite para consultar e administrar eventos acadêmicos.
O catálogo, a identidade e as inscrições usam serviços reais pelo Traefik.
O Registration controla vagas em PostgreSQL e atualiza a projeção do catálogo
pelo RabbitMQ. Inscrições pagas recebem um `checkoutUrl` do Payment e são pagas
na página do provedor simulado; sem pagamento, expiram após 15 minutos.
Certificados usam o serviço real (listagem e download da imagem PNG). Check-in
usa o serviço Go com CouchDB; notificações ainda exibem estados vazios.
Dashboard e Relatórios consultam o serviço Reports real a cada 5 segundos: inscrições
recentes (30 dias UTC), receita líquida, ocupação e presença por organização.
Eventos e atividades têm indicadores separados. Receita só aparece após eventos
Payment confirmados, nunca por estimativa.

## Executar localmente

Na raiz do repositório:

```bash
make up
make port-forward     # mantenha este comando em outro terminal
make seed-catalog     # popula exemplos no catálogo; pode ser repetido
```

Em outro terminal:

```bash
cd FrontEnd
npm install           # se as dependências ainda não estiverem instaladas
npm run dev
```

Acesse <http://localhost:8443>. Para gerir eventos, entre com
`organizer@eventhub.local` e senha `eventhub-demo` (credenciais de demonstração).
No cadastro público, escolha participante ou organizador. Para organizadores,
informe o nome de uma **nova** organização: a conta poderá gerenciar apenas
os eventos dessa organização. Esse fluxo não adiciona membros a organizações
existentes e não exige aprovação; é uma decisão do protótipo.

## Criar e publicar um evento

1. Entre como organizador e acesse **Eventos → Novo evento**.
2. Preencha título, descrição, modalidade, local ou URL, período, capacidade,
   total ocupado, preço e habilitação da lista de espera. Em eventos
   híbridos, informe tanto o local presencial quanto a URL.
3. Salve o rascunho e, se desejar, cadastre atividades. Rascunhos só aparecem
   na gestão da sua organização.
4. Volte à **Gestão de eventos** e selecione **Publicar**. O evento publicado
   aparece na consulta pública do catálogo. O botão **Cancelar** o retira da
   consulta pública.

## Inscrições e vagas

- O participante pode se inscrever diretamente no evento, sem atividades.
- Em **Minhas inscrições**, clique no nome do evento para abrir sua página e
  consultar as atividades da programação.
  O nome de uma atividade inscrita também abre sua página de detalhes.
- Inscrever-se numa atividade também cria a inscrição no evento, na mesma
  transação, quando ambos têm vaga. Se não houver vaga, retorna conflito ou entra
  na lista habilitada, sem criar o evento pai até a promoção.
- Inscrições gratuitas ficam **Confirmando** até a confirmação pelo broker.
  **Lista de espera** não ocupa vaga nem cobra; a promoção FIFO é automática.
- Evento e atividade pagos exigem pagamentos separados. Uma atividade gratuita
  de um evento pago também fica pendente até a confirmação do evento.
- Reservas pendentes não contam como inscrições confirmadas, mas bloqueiam vagas
  por 15 minutos para evitar overbooking. Antes da aprovação do pagamento,
  essas reservas não aparecem na disponibilidade pública do Catalog.
- Cancelar a inscrição no evento cancela suas inscrições nas atividades e
  libera vagas. Cancelar apenas a atividade mantém a inscrição no evento.
  O participante só pode cancelar antes do início do destino.
- O organizador pode editar capacidade e **total ocupado**. Esse total inclui
  inscrições confirmadas, pedidos aguardando Catalog e vagas externas; nunca
  pode ser menor que as inscrições autorizadas. A capacidade deve comportar
  ocupação e reservas pendentes.
- A projeção de vagas no Catalog é eventualmente consistente; a decisão final
  pertence ao Registration. As telas consultam novamente os dados periodicamente.
- Na edição, vagas são salvas no Registration antes dos demais dados no Catalog.
  Uma falha parcial é informada explicitamente; não há transação entre serviços.

O Vite encaminha `/auth` e `/api/v1` para `http://127.0.0.1:8080`. Para outro
gateway, inicie o Vite com `EVENTHUB_GATEWAY_URL=http://host:porta npm run dev`.
O token fica no `sessionStorage` da aba; sair remove o token. Em produção é
necessário servir o build e configurar um proxy reverso equivalente. Definir
`VITE_API_BASE_URL` para outra origem exige também CORS no gateway.

## Certificados (RF10)

Na área do organizador, abra **Certificados → Emitir certificado**. Selecione o
evento da sua organização, opcionalmente uma atividade, e o participante pelo
nome/e-mail. A lista inclui apenas inscrições confirmadas com presença no destino
selecionado. Nenhum ID ou nome é digitado: o backend usa o perfil do Identity.
O botão **Certificado** nas listas de inscritos também permite emitir por participante.
O backend aceita a emissão com inscrição confirmada e presença registrada, mesmo antes do término. Uma tentativa
inelegível mostra os motivos no formulário; repetir a emissão retorna o mesmo
certificado. O participante encontra o resultado em **Meus certificados** e
pode baixar a imagem PNG com código de validação.
Ao clicar em **Certificado** nas listas de inscritos, a notificação distingue uma
nova emissão (`201`) de um certificado já existente (`200`), sem criar duplicatas.

Nos cartões da área do organizador, **Remover certificado** abre uma confirmação.
A remoção invalida o código antigo e permite emitir novamente para o mesmo participante,
desde que mantenha inscrição confirmada e check-in.

A presença chega pelo evento `attendance.checked_in` publicado pelo Checkin.
Não há aprovação fictícia no frontend. `make smoke-checkin` testa o fluxo real
de inscrição, presença e certificado antes do término. `make smoke-certificates`
mantém um teste isolado do contrato, com inscrição e presença publicadas pelo próprio teste.

## Check-in

Na **Gestão de eventos**, clique em **Inscritos**. Na lista de atividades,
use **Inscritos e check-in** no cartão da atividade. Cada lista mostra os
participantes reais com nome/e-mail, status da inscrição e presença.
O botão **Check-in** está disponível somente para inscrição confirmada.

O clique inicia validação assíncrona pelo Catalog: a tela mostra **Validando**
enquanto aguarda o broker, e somente mostra **Presença registrada** depois da
confirmação persistida. Recusas (fora do período, cancelamento etc.) aparecem
na linha. Check-in é permitido entre o início inclusive e o fim exclusive.
Presença no evento não substitui presença na atividade, nem o inverso.
Cliques duplicados não criam outra presença. Nome/e-mail e inscrições são
projeções eventualmente consistentes; a lista é consultada a cada segundo.
Depois de `make up`, `/health/checkin` e `/checkin/docs` devem retornar 200.

Se as rotas retornarem 404 após integrar a branch, execute `make up` na raiz
para criar banco, deployment, service e rotas do Certificates no Kubernetes.
`GET /health/certificates` e `/certificates/docs` devem retornar 200 pelo gateway.

## Configuração

| Variável | Padrão | Uso |
|---|---|---|
| `VITE_API_BASE_URL` | vazio | Base HTTP; vazio usa a mesma origem e o proxy Vite. |
| `VITE_API_TIMEOUT` | `10000` | Timeout em milissegundos. |
| `VITE_ENABLE_DEMO_CONTROLS` | `true` | Mostra controles das simulações. |
| `VITE_MOCK_LATENCY` | `400` | Latência simulada em milissegundos. |

Os controles demo não alteram inscrições reais. A edição de perfil não está
disponível no Identity atual. Dados de inscrições simuladas antigas no
localStorage não são migrados e não são mais utilizados.

## Verificação

```bash
npx tsc --noEmit
npm test
npm run build
```

Na raiz, com o gateway acessível e o cluster ativo:

```bash
kubectl -n eventhub scale deployment/registration --replicas=3
make smoke-registration
```

O teste cria 200 contas e eventos de teste, verifica exatamente 50 confirmações
após resposta do Catalog, FIFO, deduplicação, cascata e expiração. Os cenários
pagos usam o Payment real e pagam pelo checkout do provedor simulado (aprovação,
recusa, estorno e Payment fora do ar); são pulados se o Payment não estiver no
cluster. Pausa temporariamente o Catalog e o Payment e restaura as réplicas; execute
somente quando ninguém mais estiver usando o cluster. Para validar a expiração sem esperar 15 minutos, antecipa
somente o prazo da reserva criada no próprio teste via `kubectl exec`.
Contas e eventos cancelados permanecem no banco.

Consulte [integração](docs/INTEGRATION.md), [contratos](docs/API_CONTRACTS.md),
[simulações](docs/MOCKS.md) e [teste manual do gateway](../docs/teste-manual-swagger.md).
