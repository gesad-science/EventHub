# Integração com APIs reais

1. Copie `.env.example` para `.env.local`.
2. Use `VITE_DATA_SOURCE=api`.
3. Defina `VITE_API_BASE_URL` com a origem do Traefik, sem `/` final.
4. Ajuste timeout e desabilite controles demo em ambientes compartilhados.
5. Alinhe endpoint, DTO, paginação, datas, enums e códigos com a equipe de cada serviço.
6. Mapeie respostas externas nos adapters de `src/services/http`; componentes não devem ser alterados.
7. Mantenha cookies `HttpOnly/Secure/SameSite` ou implemente o interceptor de token definido pela equipe. Nunca grave refresh token em código.
8. Normalize erros para `ServiceError`, distinguindo falhas de regra (`409/422`) de falhas transitórias (`502/503/504`).
9. Preserve `Idempotency-Key` em inscrição e pagamento. Não aplique retry automático em escrita sem idempotência.
10. Faça contract tests entre interfaces internas e DTOs reais, testes no Gateway e E2E para o fluxo pago.

## Diagnóstico de incompatibilidades

Compare método, URL, headers, código, `Content-Type`, timezone, enum e estrutura JSON. Registre `traceId` retornado pelo Gateway. Mudanças de contrato devem ser absorvidas no adapter específico, nunca espalhadas nas páginas.

## Autenticação

O adapter usa `credentials: include`, adequado a sessão por cookie. Caso a equipe adote bearer JWT, centralize a inclusão do header em `src/services/http/client.ts` e implemente renovação coordenada. Os guards do frontend melhoram UX, mas não são fronteira de segurança.
