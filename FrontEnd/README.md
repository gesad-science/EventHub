# EventHub

Frontend demonstrável para gerenciamento de eventos acadêmicos e profissionais, desenvolvido para a disciplina de Arquitetura de Software da UECE. O projeto simula toda a jornada sem implementar backend, banco, fila ou pagamento real.

## Stack

React 19, TypeScript, Vite, Tailwind CSS 4, React Router Data Mode, TanStack Query, React Hook Form/Zod disponíveis para formulários e contratos, Lucide e Recharts.

## Executar

```bash
pnpm install
cp .env.example .env.local
pnpm dev
```

No Figma Make o servidor já é iniciado pela plataforma. Verificações:

```bash
pnpm test
pnpm build
pnpm format
```

## Configuração

| Variável | Uso |
|---|---|
| `VITE_DATA_SOURCE` | `mock` ou `api` |
| `VITE_API_BASE_URL` | Origem do Traefik |
| `VITE_API_TIMEOUT` | Timeout HTTP em ms |
| `VITE_ENABLE_DEMO_CONTROLS` | Exibe cenários na sidebar |
| `VITE_MOCK_LATENCY` | Latência artificial |

## Perfis de demonstração

- Participante: `participante@eventhub.com`
- Organizador: `organizador@eventhub.com`
- Em mock, qualquer senha com seis caracteres é aceita.

## Arquitetura

`src/services/contracts` define portas; `src/services/mocks` e `src/services/http` são adapters intercambiáveis. `src/services/factory.ts` seleciona uma implementação uma única vez com configuração validada em `src/app/config/env.ts`. Componentes não importam fixtures nem usam `fetch`.

O mock central persiste em `localStorage`, mantém eventos, vagas, inscrições, pagamentos e indicadores coerentes e pode ser restaurado pelos controles demo.

## Estrutura

- `src/app`: providers, ambiente, factory e roteamento;
- `src/components`: design system e layouts;
- `src/pages`: telas públicas, participante e organizador;
- `src/services`: contratos e adapters;
- `src/mocks`: seed reutilizável;
- `src/types`: domínio interno;
- `docs`: contratos, rotas, regras e integração.

## Modos

**Mock:** funciona sem backend, aplica regras RN01–RN07 de forma local e oferece cenários de falha.

**API:** envia chamadas ao Gateway usando os mesmos contratos. Os endpoints são propostas e precisam ser alinhados.

## Limitações

Não há concorrência real, segurança efetiva, RabbitMQ no browser, transação distribuída, webhook ou pagamento real. Guards são UX; autorização, idempotência e capacidade atômica pertencem ao backend.

## Documentação

- [Rotas](docs/ROUTES.md)
- [Contratos REST](docs/API_CONTRACTS.md)
- [Microsserviços](docs/MICROSERVICES.md)
- [Mocks e cenários](docs/MOCKS.md)
- [Integração](docs/INTEGRATION.md)
- [Regras de negócio](docs/BUSINESS_RULES.md)
