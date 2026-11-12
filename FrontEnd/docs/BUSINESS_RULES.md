# Regras de negócio

- **RN01 — Capacidade:** o mock decrementa vagas ao reservar e envia o usuário à lista de espera quando a atividade lotada permite. Ele não simula concorrência real; o backend deverá usar uma operação atômica.
- **RN02 — Pagamento:** atividade paga começa em `pending_payment`. Sucesso ao criar pagamento não confirma inscrição.
- **RN03 — Recusa/expiração:** os estados `declined` e `expired` liberam a vaga e não geram confirmação.
- **RN04 — Cancelamento:** inscrições elegíveis mudam para `cancelled` e devolvem a vaga. A promoção automática da espera está modelada como efeito futuro do backend.
- **RN05 — Notificações:** o cenário `notification_failure` não desfaz a operação principal.
- **RN06 — Certificados:** somente `available` pode ser baixado; estados pendentes e não elegíveis mostram o motivo. O backend calcula conclusão e presença.
- **RN07 — Segurança:** guards verificam o papel retornado pelo Identity para UX. O gateway valida o JWT e o catálogo aplica autorização por organização; as demais operações simuladas não constituem fronteira de segurança.

Não alegamos prevenir overbooking distribuído, validar webhooks ou garantir transações entre serviços no navegador.
