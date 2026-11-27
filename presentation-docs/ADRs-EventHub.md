# ADRs do EventHub

Registros de decisões arquiteturais do EventHub, alinhados ao código do repositório `eventhub-catalog`. Cada ADR segue o mesmo formato: título, status, data, contexto, decisão (com as alternativas descartadas), consequências, conformidade (onde a decisão aparece no código e como é verificada) e observações.

| ADR | Decisão |
|---|---|
| [ADR-001](#adr-001) | Decomposição em microsserviços por capacidade de negócio |
| [ADR-002](#adr-002) | Controle de capacidade exclusivo do Registration, com reserva atômica no banco |
| [ADR-003](#adr-003) | Saga orquestrada pelo Registration para inscrição, pagamento e confirmação |
| [ADR-004](#adr-004) | Chamada síncrona Registration → Payment com timeout e circuit breaker |
| [ADR-005](#adr-005) | RabbitMQ com exchange topic, filas quorum por serviço e DLQ |
| [ADR-006](#adr-006) | Transactional Outbox e consumidores idempotentes |
| [ADR-007](#adr-007) | Traefik como API Gateway com ForwardAuth |
| [ADR-008](#adr-008) | Identity próprio com JWT RS256 e autorização fina nos serviços |
| [ADR-009](#adr-009) | Database per Service em instância PostgreSQL compartilhada |
| [ADR-010](#adr-010) | CQRS e projeções locais alimentadas por eventos |
| [ADR-011](#adr-011) | Integração com o provedor de pagamento por checkout hospedado e webhook |
| [ADR-012](#adr-012) | Check-in em Go com CouchDB e validação temporal delegada ao Catalog |
| [ADR-013](#adr-013) | Linguagens por serviço: TypeScript, Python e Go |
| [ADR-014](#adr-014) | Kubernetes local com minikube, Kustomize e monorepositório |
| [ADR-015](#adr-015) | Observabilidade por propagação de traceparent, logs e health checks |
| [ADR-016](#adr-016) | Notificações desacopladas com inbox e fila persistente de envio |
| [ADR-017](#adr-017) | Lista de espera FIFO persistente e expiração de reservas |
| [ADR-018](#adr-018) | Elegibilidade de certificados por presença, sem exigir o término |
| [ADR-019](#adr-019) | Contratos explícitos: OpenAPI, problem+json e envelope de eventos |

---

# ADR-001: Decomposição em microsserviços por capacidade de negócio
**Título**

Essa decisão define a decomposição do EventHub em microsserviços organizados por capacidade de negócio, cada um com dados, implantação e escala próprios.

**Status**

Aceito

**Data**

2026-11-16

**Contexto**

O EventHub reúne capacidades com perfis de carga e criticidade muito diferentes. Consultas e inscrições podem receber 20 vezes a carga normal na abertura de inscrições (RQ02), enquanto certificados ficam quase ociosos. Falhas em notificações ou relatórios não podem impedir inscrições (RQ03, RN05), e mudanças em notificações e certificados devem ser implantáveis sem reimplantar o sistema (RQ01). O enunciado sugere de 6 a 10 serviços candidatos, sem exigir um serviço por requisito funcional.

**Decisão**

O sistema é dividido em oito microsserviços de domínio e dois componentes de apoio:

+ **Identity** (RF01): usuários, organizações, login e emissão de JWT.
+ **Catalog** (RF02–RF04): eventos, atividades, programação e busca pública.
+ **Registration** (RF05–RF06): inscrições, vagas, lista de espera e orquestração da saga.
+ **Payment** (RF07): cobranças e integração com o provedor.
+ **Notification** (RF08): e-mails a partir de eventos.
+ **Check-in** (RF09): presença.
+ **Certificates** (RF10): emissão e validação de certificados.
+ **Reports** (RF11): indicadores por organização.
+ **Auth Verifier**: validação de tokens para o gateway (ForwardAuth).
+ **Fake Provider**: simulação do provedor de pagamento externo.

Catalog e Registration ficam separados para que consultas e inscrições escalem de forma independente e para que a capacidade tenha um único dono (ADR-002). Notification, Reports e Certificates só consomem eventos, de modo que sua indisponibilidade não afeta o fluxo principal.

Alternativas descartadas:
+ Monólito modular: menor custo operacional, mas sem escala seletiva nem isolamento de falhas entre módulos.
+ Serviços maiores agrupando capacidades (por exemplo, Catalog + Registration): misturaria a carga de leitura com a de escrita transacional.
+ Um serviço por requisito funcional: granularidade excessiva, contrária à orientação do enunciado.

**Consequências**

Positivo:
+ Escala por serviço: Identity, Auth Verifier e Payment rodam com 2 réplicas; Registration é validado com 3.
+ Falhas em Notification, Reports e Certificates não afetam inscrições.
+ Cada serviço evolui e é implantado de forma independente, inclusive em linguagens diferentes.

Negativo:
+ Mais componentes para operar, monitorar e versionar.
+ Operações que atravessam domínios (inscrição paga) exigem coordenação distribuída e consistência eventual.
+ Dados de outros domínios precisam ser replicados por eventos (ADR-010).

**Conformidade**
+ Cada serviço é um projeto independente em `services/<nome>/`, com Dockerfile e lock de dependências próprios.
+ Cada serviço tem `infra/k8s/<nome>/deployment.yaml` e rota própria em `infra/k8s/gateway/routes.yaml`.
+ Nenhum serviço acessa o banco de outro (ADR-009).

---

# ADR-002: Controle de capacidade exclusivo do Registration
**Título**

Essa decisão define que o Registration é a única autoridade sobre vagas e que a reserva é feita por uma atualização atômica no banco do próprio Registration.

**Status**

Aceito

**Data**

2026-11-16

**Contexto**

RN01 e RQ04 proíbem overbooking, inclusive com muitas solicitações simultâneas e com várias réplicas do serviço de inscrições. O Catalog é dono das informações dos eventos, mas consultar o Catalog a cada inscrição criaria uma dependência síncrona no caminho mais carregado e uma condição de corrida entre ler a vaga e gravar a inscrição.

**Decisão**

O Registration mantém a tabela `snapshots`, uma cópia local de eventos e atividades alimentada pelos eventos `catalog.event.*` e `catalog.activity.*`, com `capacity`, `occupied` (vagas ocupadas) e `reserved` (reservas pendentes). A reserva é um `UPDATE` condicional executado na mesma transação que grava a inscrição:

```sql
UPDATE snapshots SET occupied = occupied + :dOcc, reserved = reserved + :dRes, version = version + 1
WHERE id = :target
  AND (capacity IS NULL OR occupied + reserved + :dOcc + :dRes <= capacity)
RETURNING *;
```

Se nenhuma linha é afetada, não há vaga. A tabela tem ainda `CHECK (capacity IS NULL OR occupied + reserved <= capacity)`. A linha do evento é bloqueada (`FOR UPDATE`) durante a inscrição, um índice único parcial impede duas inscrições ativas do mesmo participante no mesmo destino, e não há contadores nem locks em memória. O Catalog recebe apenas a projeção de vagas (`registration.seats.changed`, ordenada por `revision`). As antigas rotas de reserva e liberação no Catalog foram removidas.

Alternativas descartadas:
+ Capacidade no Catalog, consultada ou decrementada por HTTP: acoplamento síncrono e corrida entre serviços.
+ Contadores ou locks em memória: não funcionam com várias réplicas.
+ Lock distribuído externo (por exemplo, Redis): dependência adicional sem ganho sobre a transação do PostgreSQL.

**Consequências**

Positivo:
+ A invariante de capacidade é garantida pelo banco, independentemente do número de réplicas.
+ A inscrição não depende da disponibilidade do Catalog no momento da reserva.

Negativo:
+ A disponibilidade exibida pelo Catalog é eventual e não inclui reservas de inscrições pagas ainda não aprovadas; ela não garante a aceitação de uma inscrição.
+ O Registration precisa receber os eventos do Catalog antes de aceitar inscrições (sem snapshot, responde 503 "Catálogo ainda não sincronizado").

**Conformidade**
+ `services/registration/src/repository.ts` (`seats`, `snapshot(..., lock)`) e `prisma/migrations/001_registrations` (restrição `CHECK` e índice `uq_active_registration`).
+ `make smoke-registration`: 200 requisições para 50 vagas com o Registration escalado para 3 réplicas devem resultar em exatamente 50 reservas.
+ `make test-registration-snapshots`: snapshots, capacidade e FIFO entre destinos.

---

# ADR-003: Saga orquestrada pelo Registration
**Título**

Essa decisão define que o fluxo de inscrição, pagamento e confirmação no catálogo é uma saga orquestrada pelo Registration, com compensações explícitas.

**Status**

Aceito

**Data**

2026-11-16

**Contexto**

Uma inscrição paga envolve três serviços com bancos próprios: Registration (vaga), Payment (cobrança) e Catalog (validação do destino e projeção pública). RN02 exige confirmação somente após o pagamento, RN03 exige liberar a vaga em caso de recusa ou expiração, e RQ04 exige transições controladas e recuperáveis. Não há como usar uma transação distribuída entre esses serviços e o broker.

**Decisão**

O participante interage apenas com o Registration, que conduz os passos e guarda o estado da saga na própria inscrição:

+ `pending_payment`: vaga reservada, cobrança criada no Payment (ADR-004), aguardando `payment.confirmed` ou `payment.declined`.
+ `pending_catalog`: pagamento aprovado (ou destino gratuito); `registration.catalog.requested` publicado, aguardando `catalog.registration.accepted` ou `rejected`, correlacionado por `requestId`.
+ `confirmed`, ou um estado terminal: `declined`, `expired`, `cancelled`.

As compensações são: liberar a vaga; marcar como `declined` quando o pagamento é recusado, o Payment está indisponível ou o Catalog rejeita; marcar como `expired` após 15 minutos; encerrar as inscrições dependentes (atividades de um evento recusado); e publicar `registration.refund_requested` quando já houve pagamento. Pagamento aprovado após a expiração (`late: true`) tenta recuperar a vaga atomicamente; sem vaga, solicita estorno. Inscrições canceladas não são reativadas.

Alternativas descartadas:
+ Coreografia pura (cada serviço reage aos eventos dos outros): o estado da inscrição ficaria espalhado e as compensações, difíceis de rastrear.
+ Two-phase commit: incompatível com o broker e com serviços heterogêneos.
+ O participante chamar o Payment diretamente: o Registration perderia o controle sobre a reserva e a correlação com a cobrança.

**Consequências**

Positivo:
+ O estado de cada inscrição é explícito e consultável em `GET /api/v1/registrations/{id}`.
+ Cada passo é uma transação local; falhas parciais têm compensação definida.

Negativo:
+ Mais estados intermediários e jobs (expiração, cobranças pendentes, promoção da fila).
+ A confirmação depende de Payment e Catalog estarem disponíveis em algum momento dentro do prazo de 15 minutos.

**Conformidade**
+ `services/registration/src/checkout.service.ts` (passo da cobrança e compensação), `payment-results.service.ts`, `confirmation.service.ts` e `registration.service.ts` (`advance`, `close`, `recoverExpired`).
+ `make smoke-registration` cobre aprovação, recusa, estorno, Payment fora do ar, expiração e pagamento tardio.
+ `make test-registration` cobre o protocolo de confirmação e os resultados de pagamento.

---

# ADR-004: Chamada síncrona Registration → Payment com timeout e circuit breaker
**Título**

Essa decisão define que a criação da cobrança é a única chamada HTTP síncrona entre serviços de domínio, protegida por timeout e circuit breaker.

**Status**

Aceito

**Data**

2026-11-16

**Contexto**

Na inscrição paga, o participante precisa do link de pagamento (`checkoutUrl`) para concluir a operação. Criar a cobrança por evento obrigaria o cliente a consultar o resultado depois e deixaria a reserva sem cobrança por um tempo indeterminado. Por outro lado, uma chamada síncrona expõe o Registration à lentidão ou à queda do Payment e do provedor.

**Decisão**

Depois de reservar a vaga e fechar a transação, o Registration chama `POST /payments` no Service interno `payment`:

+ Timeout de 2 s (`AbortSignal.timeout`), que comporta o timeout de 1,5 s do Payment para o provedor.
+ Circuit breaker `opossum`: abre com 50% de erros em uma janela de 10 s com pelo menos 5 chamadas e tenta de novo após 10 s. Recusas de negócio (4xx) não contam como falha.
+ A chamada repassa o `traceparent` e é idempotente por `registrationId`.
+ Em caso de falha, a compensação marca as inscrições criadas pela requisição como `declined`, libera as vagas e apaga a `Idempotency-Key`. A resposta é 503 (indisponível, timeout ou breaker aberto) ou 502 (recusa 4xx).
+ Inscrições promovidas da lista de espera, ou cuja cobrança não foi criada por queda do processo, têm a cobrança criada por um worker com `FOR UPDATE SKIP LOCKED`, separado do job de expiração.

A rota `POST /payments` não existe no gateway; uma NetworkPolicy só permite ao Payment receber conexões do Traefik e de pods `app=registration`.

Alternativas descartadas:
+ Pedido de cobrança assíncrono via broker: sem `checkoutUrl` na resposta e com mais estados intermediários.
+ Chamada sem circuit breaker: requisições ficariam presas enquanto o Payment estivesse degradado.

**Consequências**

Positivo:
+ O participante recebe o `checkoutUrl` na resposta 202.
+ Payment degradado causa falha rápida, com a vaga devolvida imediatamente.

Negativo:
+ Acoplamento temporal: sem Payment, não é possível iniciar inscrições pagas.
+ Não há autenticação entre serviços; a proteção do endpoint interno depende da NetworkPolicy.

**Conformidade**
+ `services/registration/src/payment.client.ts` (breaker e timeout) e `checkout.service.ts` (compensação).
+ `GET /health` do Registration expõe `paymentBreaker` (`closed`, `open`, `half_open`).
+ `infra/k8s/payment/networkpolicy.yaml`.
+ Falhas simuladas com `PROVIDER_MODE=timeout`, `PROVIDER_LATENCY_MS=3000` ou `kubectl scale deployment/payment --replicas=0` (`make smoke-registration`).

---

# ADR-005: RabbitMQ com exchange topic, filas quorum por serviço e DLQ
**Título**

Essa decisão define o RabbitMQ como broker de mensagens e a topologia usada por todos os serviços.

**Status**

Aceito

**Data**

2026-11-16

**Contexto**

Notificações, relatórios, certificados, check-in e a confirmação no catálogo não precisam ocorrer dentro da requisição que os origina (RQ03). Os serviços precisam trocar fatos de negócio sem conhecer os consumidores, com entrega confiável e tratamento de mensagens que falham repetidamente.

**Decisão**

Usar RabbitMQ 4.1 (StatefulSet com PVC) com:

+ Um exchange topic durável `eventhub.events`; a routing key é o tipo do evento, no formato `<serviço>.<entidade>.<fato>`.
+ Uma fila quorum `q.<serviço>` por serviço consumidor, com `x-delivery-limit: 5`.
+ Dead-letter exchange `eventhub.dlx`, que encaminha mensagens esgotadas para `q.<serviço>.dlq`.
+ Topologia (filas, bindings, usuário) declarada em `infra/k8s/rabbitmq/topology.json` e importada no boot do broker; os serviços fazem declaração passiva.
+ Mensagens persistentes e publisher confirms em todas as publicações.

Alternativas descartadas:
+ Apache Kafka: retenção longa e replay de fluxos não são necessários no recorte, e a operação local é mais pesada.
+ Comunicação exclusivamente HTTP: acoplamento temporal e falhas em cascata.

**Consequências**

Positivo:
+ Produtores não conhecem consumidores; um novo consumidor só precisa de uma fila e de bindings.
+ Mensagens ficam retidas enquanto o consumidor está fora; mensagens problemáticas não travam a fila.

Negativo:
+ Entrega pelo menos uma vez e sem ordem global: os consumidores precisam deduplicar e versionar (ADR-006).
+ O broker roda com uma réplica e é um ponto único de falha (mitigado pelo outbox).

**Conformidade**
+ `infra/k8s/rabbitmq/topology.json` define 7 filas, 7 DLQs e os bindings de cada serviço.
+ Os consumidores dão `nack` com requeue em falhas transitórias; o limite de 5 entregas encaminha para a DLQ.
+ Profundidade das filas e DLQs visível em `make rabbitmq-ui`.
---

# ADR-006: Transactional Outbox e consumidores idempotentes
**Título**

Essa decisão define como os eventos são publicados com confiabilidade e como os consumidores evitam efeitos duplicados.

**Status**

Aceito

**Data**

2026-11-16

**Contexto**

Publicar no broker depois de confirmar a transação pode perder o evento se o processo cair entre as duas operações; publicar antes pode anunciar uma mudança que sofreu rollback. Além disso, o RabbitMQ entrega pelo menos uma vez, e o mesmo evento pode chegar mais de uma vez.

**Decisão**

+ **Outbox:** todo serviço que publica grava o evento em uma tabela de outbox na mesma transação da mudança de estado (Identity, Catalog, Registration, Payment, Certificates). No Registration e no Identity, triggers do PostgreSQL inserem os snapshots `registration.updated` e `identity.user.updated`. No Check-in, o outbox fica no próprio documento CouchDB (ADR-012).
+ **Relay:** um worker seleciona a próxima mensagem pendente com `FOR UPDATE SKIP LOCKED`, publica com publisher confirms e só então marca como publicada. O Catalog preserva a ordem por entidade.
+ **Inbox:** cada consumidor grava o `eventId` em `processed_events` (ou no documento, no Check-in) na mesma transação em que aplica o efeito, antes do ACK.
+ Deduplicações adicionais: resultados de pagamento por `paymentId` (Registration); cobrança única por `registrationId` (Payment); chave única de negócio por aviso (Notification).
+ Republicação de snapshots no boot (Identity, Catalog e Registration), para que consumidores novos possam reconstruir seu estado.

Alternativas descartadas:
+ Publicar direto do código da requisição: perda ou anúncio indevido de eventos.
+ Change Data Capture (por exemplo, Debezium): mais infraestrutura sem necessidade no recorte.

**Consequências**

Positivo:
+ Com o broker fora, as operações continuam e os eventos são publicados quando ele volta.
+ Reentregas não produzem efeitos duplicados.

Negativo:
+ Entrega pelo menos uma vez, não exatamente uma vez; uma falha entre o publish e a marcação pode republicar o mesmo `eventId`.
+ Tabelas de outbox e inbox crescem e precisariam de limpeza em produção.

**Conformidade**
+ `services/catalog-service/app/outbox.py`, `services/registration/src/broker.service.ts`, `services/payment/app/outbox.py`, `services/certificates/app/messaging/broker.py`, `services/identity/src/profile-publisher.ts`.
+ `make test-catalog-events`: rollback, recuperação de falha simulada do broker e publicação do outbox.
+ Testes de deduplicação em `make test-reports`, `make test-notification` e `make test-certificates`.

---

# ADR-007: Traefik como API Gateway com ForwardAuth
**Título**

Essa decisão define o Traefik como único ponto de entrada do cluster e a forma como a autenticação é aplicada nas rotas.

**Status**

Aceito

**Data**

2026-11-16

**Contexto**

O EventHub expõe APIs de vários serviços, rotas públicas e protegidas, um webhook sem JWT e a página de checkout do provedor simulado. Expor cada serviço diretamente obrigaria o cliente a conhecer endereços internos e espalharia a validação de tokens.

**Decisão**

+ Traefik v3.7, instalado pelo chart Helm, como único Service exposto (NodePort 30080); os demais são ClusterIP.
+ Rotas declaradas com `IngressRoute` e `Middleware` (CRDs) em `infra/k8s/gateway/`.
+ Toda rota passa primeiro por `strip-identity-headers`, que apaga `X-User-Id`, `X-User-Email`, `X-User-Roles` e `X-Org-Id` enviados pelo cliente.
+ Rotas protegidas usam ForwardAuth: `jwt-auth` (qualquer usuário autenticado) ou `jwt-auth-organizer` (papel `organizer` ou `staff`). O Auth Verifier valida o token e devolve a identidade em cabeçalhos, que o Traefik injeta na requisição.
+ Rate limit em login, cadastro e validação pública de certificados (`auth-ratelimit`) e no webhook (`webhook-ratelimit`).
+ Health checks públicos `/health/<serviço>` reescritos para `/health` ou `/health/ready`.

Alternativas descartadas:
+ NGINX Ingress ou Kong: o Traefik integra-se diretamente aos CRDs do Kubernetes e tem ForwardAuth nativo.
+ Gateway próprio: código adicional para manter.
+ Validação do JWT em cada serviço: lógica duplicada em três linguagens.

**Consequências**

Positivo:
+ Autenticação centralizada e declarativa; um serviço novo só precisa usar os middlewares.
+ Cabeçalhos de identidade não podem ser forjados pelo cliente.

Negativo:
+ Traefik e Auth Verifier passam a ser críticos para todo o tráfego.
+ O gateway só faz a autorização grossa por papel; a autorização por organização fica em cada serviço (ADR-008).
+ Os serviços confiam nos cabeçalhos; uma rota de negócio publicada sem `strip-identity-headers` + ForwardAuth permitiria forjar identidade.

**Conformidade**
+ `infra/k8s/gateway/middlewares.yaml` e `routes.yaml`; `infra/helm/traefik-values.yaml`.
+ `make smoke` e `make smoke-catalog` verificam acesso público e restrições de autenticação.
+ `GET /whoami` mostra os cabeçalhos injetados.
---

# ADR-008: Identity próprio com JWT RS256 e autorização fina nos serviços
**Título**

Essa decisão define como usuários são autenticados, como o token é validado e onde fica a autorização.

**Status**

Aceito

**Data**

2026-11-16

**Contexto**

A plataforma tem três papéis (`participant`, `organizer`, `staff`) e é multi-organizacional: organizadores só podem administrar eventos da própria organização (RN07, RQ07). O protótipo precisa de autenticação real, mas um provedor de identidade completo aumentaria a complexidade operacional.

**Decisão**

+ Serviço Identity próprio (TypeScript/Fastify) com cadastro de participantes, cadastro de organizadores (que cria a organização na mesma operação), login com senha em scrypt e usuários organizer e staff de demonstração criados no boot.
+ Access token JWT assinado com RS256, validade de 1 hora, `iss` `eventhub-identity`, `aud` `eventhub`, `sub`, `email`, `name`, `roles` e `org_id`. O `kid` é o thumbprint da chave pública.
+ Chave pública em `GET /.well-known/jwks.json`; o Auth Verifier usa o JWKS em cache e só o busca de novo diante de um `kid` desconhecido. Sem acesso ao JWKS, responde 503.
+ Autorização fina em cada serviço, comparando `X-Org-Id` com a organização do recurso.
+ Sem autenticação entre serviços no protótipo; a fronteira é de rede (ClusterIP e NetworkPolicy).

Alternativas descartadas:
+ Keycloak ou outro servidor OAuth 2.0/OpenID Connect: complexidade desnecessária para o recorte.
+ Sessões centralizadas ou tokens opacos com introspecção: exigiriam consultar o Identity a cada requisição.

**Consequências**

Positivo:
+ Validação sem chamada ao Identity por requisição; a troca de chave é refletida no JWKS pelo `kid`.
+ A regra de negócio de acesso fica no serviço que conhece o recurso.

Negativo:
+ Não há refresh token nem revogação; um token comprometido vale até expirar.
+ Não há fluxos OAuth 2.0 padronizados para clientes de terceiros.
+ Qualquer pod no namespace sem NetworkPolicy poderia chamar um serviço com cabeçalhos forjados.

**Conformidade**
+ `services/identity/src/tokens.ts`, `passwords.ts` e `routes/auth.ts`; `services/auth-verifier/src/app.ts`.
+ Verificações de organização em `services/catalog-service/app/deps.py`, `services/registration/src/registration.service.ts`, Certificates, Check-in, Reports e Payment.
+ `make smoke-organizer` e `make smoke-reports` verificam o isolamento entre organizações.
---

# ADR-009: Database per Service em instância PostgreSQL compartilhada
**Título**

Essa decisão define como cada serviço guarda seus dados e como o isolamento entre bancos é garantido.

**Status**

Aceito

**Data**

2026-11-16

**Contexto**

Cada serviço deve ser dono dos próprios dados, sem acesso direto ao banco de outro. O ambiente local roda em um minikube com 4 CPUs e 4 GB de RAM, onde uma instância de banco por serviço seria cara. Registration e Payment exigem transações ACID; os demais serviços também se beneficiam de restrições relacionais.

**Decisão**

+ Uma instância PostgreSQL 17 (StatefulSet) com um banco e um usuário por serviço: `identity`, `catalog`, `registration`, `payment`, `certificates`, `reports` e `notification`.
+ O script de bootstrap cria banco e usuário e revoga `CONNECT` de `PUBLIC`; cada serviço só conecta ao próprio banco.
+ O Check-in usa um CouchDB próprio (ADR-012); o Fake Provider guarda estado em memória.
+ Cada serviço gerencia o próprio schema: Prisma (Registration), Alembic (Certificates, Reports, Notification), SQL embutido (Identity, Payment) e `create_all` com `ALTER` idempotentes (Catalog).

Alternativas descartadas:
+ Banco compartilhado entre serviços: acoplamento por schema.
+ Uma instância por serviço: isolamento físico, mas consumo de recursos incompatível com o ambiente local.

**Consequências**

Positivo:
+ Isolamento lógico garantido pelo próprio PostgreSQL, com baixo custo.
+ Uma única tecnologia relacional para operar e fazer backup.

Negativo:
+ A instância é ponto único de falha e os serviços disputam seus recursos.
+ Consultas que cruzam domínios precisam de projeções (ADR-010).
+ O Catalog não tem ferramenta de migração e por isso roda com uma réplica e estratégia `Recreate`.

**Conformidade**
+ `infra/k8s/postgres/init-databases.sh` e `SERVICE_DATABASES` no StatefulSet; `make db-bootstrap`.
+ Senhas geradas por `scripts/gen-secrets.sh` em `infra/k8s/secrets/postgres.env` (fora do git).
+ Nenhum serviço recebe credenciais de outro banco.

---

# ADR-010: CQRS e projeções locais alimentadas por eventos

**Título**

Essa decisão define como os serviços leem dados de outros domínios e como as leituras públicas são separadas das escritas.

**Status**

Aceito

**Data**

2026-11-16

**Contexto**

Vários serviços precisam de dados que não lhes pertencem: o Registration precisa de capacidade e janelas de inscrição; Check-in, Certificates e Notification precisam de nomes, e-mails, títulos e estados de inscrição; Reports precisa de tudo. Buscar esses dados por HTTP criaria fan-out e dependências em cascata. A busca pública do catálogo (RQ02) tem perfil de carga diferente da gestão de eventos.

**Decisão**

+ **CQRS no Catalog:** comandos no schema `public` e consultas públicas no schema `catalog_read` do mesmo banco. A leitura é atualizada pelo consumo dos próprios eventos `catalog.*` e das projeções de vagas, com backfill no startup.
+ **CQRS no Reports:** um banco de leitura alimentado por todos os eventos (binding `#`) e agregado por organização em transação `REPEATABLE READ`.
+ **Projeções locais (event-carried state transfer):** Registration (`snapshots`), Check-in (`target:` e `profile:`), Certificates (destinos, inscrições, presenças e perfis) e Notification (perfis, destinos e inscrições), versionadas por `updated_at` ou `revision`.
+ Os produtores publicam snapshots completos e os republicam no boot.

Alternativas descartadas:
+ Consultas HTTP entre serviços: acoplamento temporal e fan-out.
+ Leitura direta do banco de outro serviço: viola ADR-009.
+ Cache distribuído (Redis/Valkey): mais uma dependência, sem necessidade com as projeções locais.

**Consequências**

Positivo:
+ Leituras sem chamadas entre serviços; serviços secundários isolados de falhas dos demais.
+ A busca pública pode evoluir separadamente da gestão.

Negativo:
+ Dados duplicados e convergência eventual; após criar ou publicar um evento, é preciso aguardar a projeção.
+ Ausência temporária de dados (perfil ou destino ainda não recebido) precisa ser tratada explicitamente (503 ou estado `waiting`).

**Conformidade**
+ `services/catalog-service/app/read_models.py`, `catalog_projection.py` e `routers/public.py` (rotas públicas só usam o modelo de leitura).
+ `services/reports/app/projection.py`.
+ `make test-catalog-cqrs`: isolamento dos modelos e atualização das projeções.


---

# ADR-011: Integração com o provedor de pagamento por checkout hospedado e webhook

**Título**

Essa decisão define como o Payment se integra ao provedor externo e como mantém a cobrança consistente diante de falhas.

**Status**

Aceito

**Data**

2026-11-16

**Contexto**

RF07 exige iniciar o pagamento em um provedor externo simulado e registrar confirmação, recusa ou expiração. O EventHub não deve manipular números de cartão. Webhooks podem se perder, chegar duplicados ou ser forjados, e chamadas ao provedor podem falhar.

**Decisão**

+ **Checkout hospedado:** o Payment cria o checkout no Fake Provider (`POST /v1/checkouts`, API key, timeout de 1,5 s, idempotency key igual ao id da cobrança) e devolve o `checkoutUrl`; o participante paga na página do provedor e o EventHub guarda só os 4 últimos dígitos.
+ **Webhook assinado:** o provedor chama `POST /webhooks/provider` via Traefik, sem JWT, com `Provider-Signature: t=<unix>,v1=<hex>` (HMAC-SHA256 de `<t>.<corpo>`); webhooks com mais de 5 minutos são recusados e os duplicados ignorados.
+ **Máquina de estados** pura (`PENDING`, `CONFIRMED`, `DECLINED`, `EXPIRED`, `CANCELLED`, `REFUND_PENDING`, `REFUNDED`); a transição e o evento são gravados juntos (outbox).
+ **Ações fora da transação:** cancelar checkout e estornar viram ações pendentes executadas por um worker com retry e backoff exponencial (até 5 min).
+ **Reconciliação:** cobranças `PENDING` são conferidas no provedor a cada 60 s; passado `expiresAt` + 2 min sem aviso do Registration, a cobrança expira sozinha.
+ O Payment não altera inscrições: publica `payment.confirmed` (com `late: true` após a expiração), `payment.declined` e `payment.refunded`.

Alternativas descartadas:
+ Receber dados do cartão no EventHub: risco de segurança e de conformidade.
+ Confiar apenas no webhook: um webhook perdido deixaria a cobrança pendente para sempre.

**Consequências**

Positivo:
+ Webhook perdido, provedor lento e corridas (pagar após cancelar ou expirar) têm tratamento definido.
+ O Fake Provider permite simular falhas (`PROVIDER_MODE=decline|timeout|random`, `PROVIDER_LATENCY_MS`).

Negativo:
+ Mais estados e workers no Payment.
+ O Fake Provider guarda estado em memória e roda com uma réplica; reiniciá-lo perde checkouts abertos.

**Conformidade**
+ `services/payment/app/domain.py`, `service.py`, `provider.py` e `routes/webhooks.py`; `services/fake-provider/`.
+ `infra/k8s/fake-provider/networkpolicy.yaml`: o provedor só recebe do Payment e do Traefik.
+ `make smoke-payment` e testes em `services/payment/tests/`.


---

# ADR-012: Check-in em Go com CouchDB e validação temporal delegada ao Catalog

**Título**

Essa decisão define a tecnologia, o modelo de dados e o fluxo de validação do serviço de Check-in.

**Status**

Aceito

**Data**

2026-11-16

**Contexto**

RF09 exige registrar presença apenas de inscritos e evitar duplicatas, inclusive com cliques simultâneos e várias réplicas. A regra de período (o check-in só vale durante o evento ou a atividade) depende de dados do Catalog, que podem mudar. O grupo também queria demonstrar interoperabilidade com uma terceira tecnologia (RQ05).

**Decisão**

+ Serviço em Go 1.24 (`net/http` e `amqp091-go`) com banco CouchDB 3.4 exclusivo, sem porta externa.
+ Um documento por participante e destino (`attendance:` + SHA-256 de participante e destino), contendo inscrições, pedido pendente, presença e o outbox do próprio documento. Toda alteração é feita por CAS sobre `_rev`, com até 20 tentativas.
+ `POST /api/v1/checkins/registrations/{id}` exige inscrição `confirmed`, grava o pedido e publica `checkin.attendance.requested`; responde 202 (novo pedido) ou 200 (repetição).
+ O Catalog valida organização, destino publicado e não cancelado e o intervalo `[início, término)`, e responde `catalog.checkin.accepted` ou `rejected`, correlacionado por `requestId`.
+ Com a resposta aceita, a presença e o evento `attendance.checked_in` são gravados atomicamente no mesmo documento. Pedidos sem resposta expiram como `validation_timeout` (120 s no deployment), nunca como presença.

Alternativas descartadas:
+ Validar o período com snapshots locais no Check-in: duplicaria a regra do Catalog.
+ PostgreSQL com tabela de outbox: viável, mas não exercitaria concorrência otimista por documento nem uma terceira tecnologia.

**Consequências**

Positivo:
+ Uma única presença por participante e destino, mesmo com várias réplicas, sem locks em memória.
+ Presença e evento são atômicos sem precisar de transações entre documentos.

Negativo:
+ Mais uma linguagem e mais um banco para operar.
+ Listagens usam varredura por prefixo em `_all_docs`, adequada ao volume de demonstração, mas não a grandes volumes.
+ A confirmação depende do Catalog estar disponível dentro do prazo do pedido.

**Conformidade**
+ `services/checkin/service.go`, `repository.go` e `broker.go`; `services/catalog-service/app/checkin_validation.py`.
+ `make test-checkin` (testes Go com race detector) e `make test-catalog-checkin` (limites temporais e correlação).
+ `make smoke-checkin`: 24 cliques simultâneos por destino em três réplicas.


---

# ADR-013: Linguagens por serviço: TypeScript, Python e Go

**Título**

Essa decisão define a linguagem e o framework de cada serviço.

**Status**

Aceito

**Data**

2026-11-16

**Contexto**

O enunciado exige pelo menos duas tecnologias e contratos explícitos entre elas (RQ05). O grupo domina Python e TypeScript. Os serviços têm perfis diferentes: regras transacionais, integração com sistemas externos, processamento de eventos e geração de imagens.

**Decisão**

+ **TypeScript (Node 22):** Identity e Auth Verifier com Fastify e `jose`; Registration com NestJS, Prisma e `opossum`, pela estrutura modular e pelo ecossistema de validação e circuit breaker.
+ **Python 3.12/3.13 com FastAPI:** Catalog (SQLAlchemy), Payment (asyncpg e aio-pika), Notification, Certificates (Pillow para o PNG), Reports e Fake Provider.
+ **Go 1.24:** Check-in (ADR-012).
+ Integração exclusivamente por HTTP/JSON e pelo envelope de eventos (ADR-019); nenhum código é compartilhado entre serviços.

Alternativas descartadas:
+ Uma única linguagem: simplificaria a operação, mas não atenderia ao requisito de heterogeneidade.
+ Java/Spring Boot: fora do domínio do grupo.

**Consequências**

Positivo:
+ Interoperabilidade demonstrada nos fluxos Registration (TS) ↔ Payment (Python) e Check-in (Go) ↔ Catalog (Python).
+ Cada serviço usa bibliotecas adequadas à sua responsabilidade.

Negativo:
+ Três toolchains (Yarn, uv/pip e Go), estilos de código e práticas de teste diferentes.
+ Contratos precisam ser documentados com cuidado, sem tipos compartilhados.

**Conformidade**
+ Dockerfiles em `services/*/Dockerfile` (`node:22-alpine`, `python:3.12-slim`/`3.13-slim`, `golang:1.24-alpine`).
+ Contratos em OpenAPI e nos READMEs de cada serviço.


---

# ADR-014: Kubernetes local com minikube, Kustomize e monorepositório

**Título**

Essa decisão define a organização do código e a forma de executar o EventHub localmente.

**Status**

Aceito

**Data**

2026-11-16

**Contexto**

A solução precisa ser reproduzível localmente, com instruções claras (RQ08), e precisa demonstrar réplicas, falhas e isolamento de rede. Os segredos não podem ficar no repositório (RQ07). O enunciado recomenda Docker Compose, mas não o exige.

**Decisão**

+ **Monorepositório** com `services/<nome>/` (projetos independentes), `infra/k8s/` (manifests Kustomize), `infra/helm/` (values do Traefik), `scripts/` e `docs/`.
+ **Kubernetes local com minikube** (perfil e namespace `eventhub`, 4 CPUs e 4 GB). Imagens construídas com `minikube image build` e `imagePullPolicy: Never`.
+ `make up` cria o cluster, gera os segredos, instala o Traefik, constrói as imagens e aplica os manifests; `make smoke-*` e `make test-*` validam cada serviço.
+ Segredos gerados por `scripts/gen-secrets.sh` em `infra/k8s/secrets/` (fora do git) e injetados por `secretGenerator`; o repositório só tem arquivos `.example`.
+ Probes de liveness e readiness em todos os serviços; NetworkPolicies para Payment e Fake Provider.

Alternativas descartadas:
+ Docker Compose: mais simples, mas sem réplicas declarativas, probes e NetworkPolicy.
+ Repositórios separados por serviço: dificultaria versionar a topologia do broker, os manifests e os contratos em conjunto.

**Consequências**

Positivo:
+ Ambiente próximo de um cluster real, com escala por serviço e simulação de falhas por `kubectl scale`.
+ Um único comando sobe o sistema.

Negativo:
+ Exige minikube, kubectl, helm e conhecimento de Kubernetes; consome mais recursos que o Compose.
+ Não há HorizontalPodAutoscaler; réplicas são definidas manualmente.
+ O monorepositório exige disciplina para manter os builds independentes.

**Conformidade**
+ `Makefile`, `scripts/up.sh`, `scripts/build-images.sh`, `scripts/gen-secrets.sh`, `infra/k8s/kustomization.yaml`.
+ `.gitignore` exclui `infra/k8s/secrets/*` exceto os `.example`.

---

# ADR-015: Observabilidade por propagação de traceparent, logs e health checks

**Título**

Essa decisão define o nível de observabilidade do protótipo e o caminho de evolução.

**Status**

Aceito

**Data**

2026-11-16

**Contexto**

RQ06 exige rastrear uma inscrição entre os componentes e diagnosticar falhas. Uma pilha completa (OpenTelemetry, coletor, backend de traces e Grafana) exigiria instrumentação em três linguagens e mais componentes no cluster, que já usa 4 GB de RAM.

**Decisão**

+ Propagar o cabeçalho W3C `traceparent`: o Registration o recebe ou gera, repassa ao Payment em `POST /payments` e o grava em `registration.payment.requested`; o Payment o grava em todos os eventos da cobrança; o Catalog o grava nos eventos originados por requisições HTTP. Os demais eventos são correlacionados por `registrationId`.
+ Logs por serviço; o Payment registra cada transição com `registration=<id> trace=<trace id>`; o Traefik gera log de acesso JSON.
+ `GET /health` e `GET /health/ready` em todos os serviços, expostos em `/health/<serviço>`; o Registration expõe o estado do circuit breaker; o Reports expõe `streamConnected` e `lastProjectedAt`.
+ Painéis existentes: dashboard do Traefik e console do RabbitMQ (filas e DLQs).
+ OpenTelemetry, coletor e Grafana ficam adiados.

Alternativas descartadas no recorte:
+ OpenTelemetry + Grafana/Jaeger: planejado, mas não implementado.
+ Apenas logs locais sem correlação: não atenderia ao RQ06.

**Consequências**

Positivo:
+ Uma inscrição pode ser seguida por `registrationId` e trace id nos logs, sem infraestrutura extra.
+ O formato W3C permite adotar OpenTelemetry depois sem mudar os contratos.

Negativo:
+ Não há traces centralizados, métricas agregadas nem alertas.
+ O diagnóstico de falhas distribuídas depende de correlacionar logs manualmente.

**Conformidade**
+ `services/registration/src/checkout.service.ts` (`traceparentFrom`), `services/payment/app/service.py`, `services/catalog-service/app/outbox.py`.
+ `make logs s=<serviço>`, `make dashboard`, `make rabbitmq-ui`.


---

# ADR-016: Notificações desacopladas com inbox e fila persistente de envio

**Título**

Essa decisão define como o Notification recebe fatos de negócio e envia e-mails sem afetar as operações essenciais.

**Status**

Aceito

**Data**

2026-11-16

**Contexto**

RF08 exige comunicar inscrição, confirmação, cancelamento, pagamento e outras alterações; RN05 exige que falhas nas notificações não desfaçam inscrições. O SMTP pode falhar, e o mesmo fato pode chegar mais de uma vez.

**Decisão**

+ O Notification só consome eventos (`registration.#`, `payment.#`, `attendance.checked_in`, `certificate.*`, `catalog.*`, `identity.user.updated`); não há API para enviar mensagens.
+ Inbox (`processed_events`), projeções e pedidos de envio são gravados na mesma transação, antes do ACK.
+ A fila `notifications` tem chave única de negócio por aviso, que evita duplicatas mesmo com `eventId` diferente.
+ Um worker envia por SMTP ao Mailpit, com `FOR UPDATE SKIP LOCKED`; falhas registram tentativa e erro e reagendam com backoff de 2 s a 5 min, sem descartar o e-mail.
+ Eventos anteriores à primeira implantação apenas reconstroem dados (`notify_since`), sem disparar e-mails antigos. Mensagens que chegam antes do perfil ou do título ficam em espera.

Alternativas descartadas:
+ Envio síncrono dentro da inscrição: violaria RN05.
+ Retry apenas pelo broker: esgotaria o limite de entregas durante uma falha de SMTP.

**Consequências**

Positivo:
+ Notification ou SMTP fora do ar não afetam inscrições; os e-mails são enviados na recuperação.
+ Sem e-mails duplicados por reentrega.

Negativo:
+ Entrega pelo menos uma vez: se o SMTP aceitar e o processo cair antes do commit, o e-mail pode ser reenviado.
+ O frontend ainda usa uma inbox simulada; o serviço implementa só o canal de e-mail.

**Conformidade**
+ `services/notification/app/workers.py`, `projection.py` e `delivery.py`; migrações em `services/notification/migrations/`.
+ `make test-notification` e `make smoke-notification` (interrompe Notification e Mailpit e verifica a recuperação).


---

# ADR-017: Lista de espera FIFO persistente e expiração de reservas

**Título**

Essa decisão define como reservas expiram e como vagas liberadas são oferecidas à lista de espera.

**Status**

Aceito

**Data**

2026-11-16

**Contexto**

RN02 exige que reservas pendentes expirem em prazo configurável e liberem a vaga; RN04 permite oferecer a vaga liberada ao próximo da lista de espera; RF06 exige lista de espera quando habilitada. Esses processos precisam funcionar com várias réplicas e sem perder ordem.

**Decisão**

+ Eventos e atividades têm `waitlist_enabled` (padrão `false`). Sem vaga, destinos habilitados recebem inscrições `waitlisted`, sem reserva nem cobrança, ordenadas por `queue_order`.
+ Reservas `pending_payment` e `pending_catalog` têm prazo de 15 minutos.
+ Um loop no Registration roda a cada segundo: expira reservas vencidas (`registration.expired`) e promove o primeiro elegível de cada destino, ambos com `FOR UPDATE SKIP LOCKED`. Não há ultrapassagem no mesmo destino, e uma atividade em espera não cria inscrição no evento até a promoção.
+ A promoção paga cria a cobrança só nesse momento, pelo worker de cobranças (ADR-004).
+ Cancelamento pelo participante é permitido antes do início do destino; cancelar o evento cancela as atividades. O cancelamento do evento pela organização cancela todas as inscrições associadas.

Alternativas descartadas:
+ Agendador externo (CronJob): mais um componente, sem ganho.
+ Fila de espera em memória: não sobreviveria a reinícios nem funcionaria com várias réplicas.

**Consequências**

Positivo:
+ Expiração e promoção funcionam com várias réplicas, sem processamento duplicado.
+ Ordem FIFO preservada por destino.

Negativo:
+ O prazo de 15 minutos é fixo no SQL do repositório, não configurável por evento.
+ Consultas de elegibilidade da fila são complexas e precisam de índices adequados.

**Conformidade**
+ `services/registration/src/waitlist.service.ts`, `broker.service.ts` (`runExpiration`) e `repository.ts` (`lockExpiringEvent`, `lockWaitingEvent`).
+ `make test-registration` e `make smoke-registration` (FIFO, cascata e expiração).


---

# ADR-018: Elegibilidade de certificados por presença, sem exigir o término

**Título**

Essa decisão define as regras de emissão de certificados e o formato do código de autenticação.

**Status**

Aceito

**Data**

2026-11-16

**Contexto**

RF10 exige certificados para participantes elegíveis segundo presença e conclusão; RN06 diz que certificados são emitidos apenas após o evento ou a atividade e para quem atende ao critério de presença. Os certificados precisam ser validáveis publicamente sem permitir enumeração.

**Decisão**

+ Emissão por organizer ou staff da organização (`POST /api/v1/certificates`), idempotente por participante e destino (restrição única).
+ Regras avaliadas em conjunto (Specification/Composite), retornando todos os motivos em 409: destino não cancelado, evento publicado, inscrição confirmada e presença registrada (`attendance.checked_in`).
+ Critério de presença como Strategy (`ELIGIBILITY_MODE`): `attendance` no deployment; `registration` apenas para demonstração.
+ **Por decisão funcional, o término do evento ou da atividade não é condição de elegibilidade.**
+ Código `EH-XXXX-XXXX-XXXX` em Crockford Base32 (55 bits aleatórios) com dígito verificador Luhn mod 32; validação pública com rate limit no gateway.
+ Conteúdo congelado na emissão; a remoção invalida o código e publica `certificate.deleted`.

Alternativas descartadas:
+ Exigir o término, como RN06: impediria emitir o certificado ao final de uma atividade ainda dentro do período do evento.
+ Aceitar inscrição confirmada como presença: violaria RF10.

**Consequências**

Positivo:
+ Presença real é sempre exigida; o código detecta erros de digitação sem consultar o banco.

Negativo:
+ **Diverge de RN06** quanto ao momento da emissão; a divergência deve ser justificada na entrega ou revertida reativando a condição de término.

**Conformidade**
+ `services/certificates/app/eligibility.py`, `codes.py` e `services.py`.
+ `make test-certificates` (inclui 8 emissões concorrentes que devem gerar um único certificado) e `make smoke-certificates`.

---

# ADR-019: Contratos explícitos: OpenAPI, problem+json e envelope de eventos

**Título**

Essa decisão define o formato padronizado dos contratos HTTP e assíncronos entre serviços de tecnologias diferentes.

**Status**

Aceito

**Data**

2026-11-16

**Contexto**

RQ05 exige que serviços em tecnologias distintas se comuniquem por contratos explícitos. Sem bibliotecas compartilhadas entre TypeScript, Python e Go, os formatos precisam ser convencionados e documentados.

**Decisão**

+ **HTTP:** todos os serviços publicam OpenAPI (Swagger em `/<serviço>/docs` pelo gateway) e respondem erros em `application/problem+json` (RFC 7807).
+ **Eventos:** envelope único `{eventId, type, version: 1, occurredAt, traceparent, payload}`, em que `type` é a routing key.
+ Valores monetários sempre em centavos (`amountCents`) e moeda `BRL`; status de pagamento em maiúsculas e de inscrição em minúsculas; eventos `registration.*` sempre com `registrationId`.
+ Fatos são nomeados no passado e diferenciados de pedidos: `registration.payment.requested` é um fato (a cobrança já existe), enquanto `registration.catalog.requested` e `checkin.attendance.requested` são pedidos com resposta correlacionada.
+ Consumidores validam o payload na entrada (zod, Pydantic ou validação em Go); mensagens inválidas vão para a DLQ.

Alternativas descartadas:
+ Schema registry ou Protobuf/Avro: mais infraestrutura do que o recorte exige.
+ Contratos implícitos sem versão: dificultariam a evolução.

**Consequências**

Positivo:
+ Qualquer serviço pode produzir ou consumir eventos sem dependências de código.
+ Erros têm formato uniforme para o frontend.

Negativo:
+ Compatibilidade verificada por testes e documentação, não por um schema central.
+ Alguns consumidores mantêm aliases de campos legados (por exemplo, `userId` e `participantId`).

**Conformidade**
+ Contratos documentados nos READMEs de `services/payment`, `services/checkin`, `services/certificates`, `services/notification`, `services/reports` e no README raiz.
+ Esquemas de validação: `services/registration/src/broker.service.ts` (zod), `services/catalog-service/app/seats_projection.py` e `checkin_validation.py` (Pydantic).

