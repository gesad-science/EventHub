# EventHub — frontend

Aplicação React/Vite para consultar e administrar eventos acadêmicos.
O catálogo e a identidade usam os serviços reais pelo Traefik. Inscrições,
pagamentos, notificações, check-in, certificados e relatórios continuam
simulados por padrão; **não reservam vagas no banco nem realizam pagamentos**.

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
2. Preencha título, descrição, modalidade, local ou URL e período. Em eventos
   híbridos, informe tanto o local presencial quanto a URL.
3. Salve o rascunho e, se desejar, cadastre atividades. Rascunhos só aparecem
   na gestão da sua organização.
4. Volte à **Gestão de eventos** e selecione **Publicar**. O evento publicado
   aparece na consulta pública do catálogo. O botão **Cancelar** o retira da
   consulta pública.

O Vite encaminha `/auth` e `/api/v1` para `http://127.0.0.1:8080`. Para outro
gateway, inicie o Vite com `EVENTHUB_GATEWAY_URL=http://host:porta npm run dev`.
O token fica no `sessionStorage` da aba; sair remove o token. Em produção é
necessário servir o build e configurar um proxy reverso equivalente. Definir
`VITE_API_BASE_URL` para outra origem exige também CORS no gateway.

## Configuração

| Variável | Padrão | Uso |
|---|---|---|
| `VITE_DATA_SOURCE` | `mock` | Outros serviços: `mock` ou adapters HTTP experimentais `api`. Catálogo e identidade são sempre reais. |
| `VITE_API_BASE_URL` | vazio | Base HTTP; vazio usa a mesma origem e o proxy Vite. |
| `VITE_API_TIMEOUT` | `10000` | Timeout em milissegundos. |
| `VITE_ENABLE_DEMO_CONTROLS` | `true` | Mostra controles das simulações. |
| `VITE_MOCK_LATENCY` | `400` | Latência simulada em milissegundos. |

O modo `api` dos demais serviços é apenas uma proposta de contrato e não
representa uma integração concluída. As simulações persistem no navegador;
restaurá-las não altera o catálogo. A edição de perfil não está disponível no
Identity atual.

## Verificação

```bash
npx tsc --noEmit
npm test
npm run build
```

Consulte [integração](docs/INTEGRATION.md), [contratos](docs/API_CONTRACTS.md),
[simulações](docs/MOCKS.md) e [teste manual do gateway](../docs/teste-manual-swagger.md).
