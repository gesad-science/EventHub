# Mocks e cenários

## Organização

- `src/mocks/seed.ts`: fixture central com 3 organizações, 10 eventos, 20 atividades, usuários, inscrições, pagamentos, notificações e certificados.
- `src/services/mocks/index.ts`: adapter comportamental e store compartilhado.
- `localStorage[eventhub:mock:v1]`: persistência substituível.
- `src/services/contracts`: interfaces consumidas pela aplicação.

## Perfis

- Participante: `participante@eventhub.com`
- Organizador UECE: `organizador@eventhub.com`
- A senha pode ser qualquer texto com seis caracteres no ambiente mock.

## Cenários

O seletor na sidebar aparece quando `VITE_ENABLE_DEMO_CONTROLS=true`:

- operação normal;
- Notification Service indisponível;
- serviço HTTP temporariamente indisponível;
- timeout;
- restauração dos dados iniciais.

Os dados incluem inscrição gratuita, reserva paga, lista de espera, pagamento pendente/aprovado, check-in e certificados em três estados. O checkout permite aprovação, processamento, recusa, expiração e erro de comunicação.

## Limitações

O mock executa em uma única aba/processo, não representa concorrência, filas, JWT real, webhooks assinados ou consistência eventual. Testes distribuídos pertencem aos microsserviços.
