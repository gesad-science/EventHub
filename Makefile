PROFILE ?= eventhub
NS := eventhub
export MINIKUBE_PROFILE := $(PROFILE)

.PHONY: up build deploy smoke smoke-catalog smoke-organizer smoke-registration smoke-payment fake-provider smoke-certificates smoke-checkin smoke-reports replay-reports reconcile-reports-payments smoke-notification test-notification mailpit-ui test-reports test-checkin test-certificates test-registration test-registration-snapshots test-catalog-cqrs test-catalog-events test-catalog-checkin seed-catalog port-forward dashboard rabbitmq-ui psql db-bootstrap logs status test down destroy

up:            ## cluster + Traefik + imagens + manifests
	./scripts/up.sh

build:         ## rebuilda as imagens e reinicia os deployments
	./scripts/build-images.sh
	$(MAKE) deploy
	kubectl -n $(NS) rollout restart deployment/identity deployment/auth-verifier deployment/catalog-service deployment/registration deployment/payment deployment/certificates deployment/checkin deployment/reports deployment/notification

deploy:        ## reaplica os manifests
	@if kubectl -n $(NS) get deploy payment -o jsonpath='{.spec.template.spec.containers[0].env[*].name}' 2>/dev/null | grep -qw DATABASE_URL; then echo "Execute make migrate-payment-couchdb antes de deploy para preservar o historico."; exit 1; fi
	kubectl -n $(NS) delete deployment/fake-provider service/fake-provider networkpolicy/fake-provider --ignore-not-found
	kubectl apply -k infra/k8s

smoke:         ## teste ponta a ponta pelo gateway
	./scripts/smoke.sh
	$(MAKE) smoke-catalog
	$(MAKE) smoke-payment

smoke-catalog: ## testes do catálogo, autenticação e isolamento pelo gateway
	python3 services/catalog-service/test_gateway.py

smoke-organizer: ## testa cadastro de organizador e isolamento pelo gateway
	node scripts/test-organizer-registration.mjs

smoke-registration: ## 200/50 vagas, confirmação pelo broker, FIFO, pagamentos e cascata
	REQUIRE_PAYMENT=1 node scripts/test-registrations.mjs

smoke-payment: ## Payment e saga de inscrição paga/gratuita, aprovação e recusa
	./scripts/smoke-payment.sh
	GATEWAY_URL="http://$$(minikube -p $(PROFILE) ip):30080" node scripts/smoke-registration-payment.mjs

fake-provider: ## executa o provedor simulado fora do cluster (use junto com make up)
	./scripts/run-fake-provider.sh

smoke-certificates: ## emissão com presença antes do término, download e validação pelo gateway
	NAMESPACE=$(NS) bash services/certificates/test_certificates.sh

smoke-checkin: ## evento e atividade, nomes/e-mails, duplicatas, recusa e certificado com presença real
	NAMESPACE=$(NS) node scripts/test-checkin.mjs

smoke-reports: ## indicadores reais por organização, atualização, pagamento/reembolso e deduplicação
	NAMESPACE=$(NS) node scripts/test-reports.mjs

replay-reports: ## recupera certificados históricos e mensagens da DLQ somente para Reports
	NAMESPACE=$(NS) bash scripts/replay-reports.sh

reconcile-reports-payments: ## remove da projeção pagamentos sintéticos sem cobrança no Payment
	NAMESPACE=$(NS) bash scripts/reconcile-reports-payments.sh

smoke-notification: ## e-mails reais no Mailpit, deduplicação e recuperação de falhas
	NAMESPACE=$(NS) node scripts/test-notification.mjs

test-notification: ## inbox, SMTP, projeções, histórico e retry com banco isolado
	kubectl -n $(NS) exec -i deploy/notification -- python - < services/notification/test_notification.py

test-reports: ## projeções, agregações e autorização com PostgreSQL isolado
	kubectl -n $(NS) exec -i deploy/reports -- python - < services/reports/test_reports.py

test-checkin: ## testes Go com race detector e vet sem instalar Go no host
	docker run --rm -v "$(CURDIR)/services/checkin:/src:ro" -w /src -e GOCACHE=/tmp/go-build -e GOPATH=/tmp/go golang:1.24 sh -c 'go test -race -count=1 ./... && go vet ./...'

test-catalog-checkin: ## regras de período e cancelamento sem persistir dados
	kubectl -n $(NS) exec -i deploy/catalog-service -- python - < services/catalog-service/test_checkin.py

test-certificates: ## testes unitários e PostgreSQL isolado dentro do pod
	kubectl -n $(NS) exec -i deploy/certificates -- python - < services/certificates/test_certificates.py

test-registration: ## testes unitários de confirmação, pagamento e FIFO
	cd services/registration && corepack yarn test

.PHONY: test-circuit-breaker
test-circuit-breaker: ## demonstra abertura, bloqueio, sondagem e recuperação Registration → Payment
	cd services/registration && corepack yarn build && node --test test/checkout.test.cjs

.PHONY: migrate-payment-couchdb test-payment
migrate-payment-couchdb: ## migra o histórico do Payment; pausa Payment/Registration durante a importação
	NAMESPACE=$(NS) bash scripts/migrate-payment-couchdb.sh

test-payment: ## testes com bancos CouchDB temporários (TEST_COUCHDB_URL/USER/PASSWORD)
	@test -n "$$TEST_COUCHDB_URL" || { echo "Defina TEST_COUCHDB_URL, TEST_COUCHDB_USER e TEST_COUCHDB_PASSWORD"; exit 1; }
	cd services/payment && uv run pytest -q

test-registration-snapshots: ## proteção contra snapshots antigos sem deixar dados de teste
	kubectl -n $(NS) exec -i deploy/registration -- node - < services/registration/test-snapshots.cjs

test-catalog-cqrs: ## isolamento entre modelos de comandos e consultas, sem dados persistentes
	kubectl -n $(NS) exec -i deploy/catalog-service -- python - < services/catalog-service/test_cqrs.py

test-catalog-events: ## verifica eventos do catálogo no RabbitMQ
	kubectl -n $(NS) exec -i deploy/catalog-service -- python - < services/catalog-service/test_events.py
	kubectl -n $(NS) exec -i deploy/catalog-service -- python - < services/catalog-service/test_outbox.py

seed-catalog: ## adiciona eventos de demonstração usando o gateway
	python3 scripts/seed-catalog.py

port-forward:  ## gateway em http://localhost:8080 (útil para acessar do Windows no WSL)
	kubectl -n $(NS) port-forward svc/traefik 8080:80

dashboard:     ## dashboard do Traefik em http://localhost:9000/dashboard/
	kubectl -n $(NS) port-forward deploy/traefik 9000:8080

rabbitmq-ui:   ## management do RabbitMQ em http://localhost:15672 (credenciais em infra/k8s/secrets/rabbitmq.env)
	kubectl -n $(NS) port-forward svc/rabbitmq 15672:15672

mailpit-ui:    ## caixa de e-mails de demonstração em http://localhost:8025
	kubectl -n $(NS) port-forward svc/mailpit 8025:8025

psql:          ## psql como superusuário
	kubectl -n $(NS) exec -it statefulset/postgres -- psql -U postgres

db-bootstrap:  ## recria bancos/usuários que faltarem (ao adicionar um serviço)
	kubectl -n $(NS) exec statefulset/postgres -- /docker-entrypoint-initdb.d/init-databases.sh

logs:          ## logs de todas as réplicas de um serviço: make logs s=identity
	@test -n "$(s)" || { echo "uso: make logs s=<serviço>  (identity, auth-verifier, catalog-service, registration, payment, checkin, certificates, reports, notification, mailpit, couchdb, traefik, postgres, rabbitmq, whoami)"; exit 1; }
	kubectl -n $(NS) logs -f -l app=$(s) --all-containers --prefix --max-log-requests 10

status:
	kubectl -n $(NS) get pods,svc,ingressroute

test:          ## unitários; os do payment com banco rodam se TEST_COUCHDB_URL estiver definido
	cd services/auth-verifier && yarn test
	cd services/payment && uv run pytest -q
	cd services/fake-provider && uv run pytest -q

down:          ## para o cluster (mantém os dados)
	minikube -p $(PROFILE) stop

destroy:       ## apaga o cluster e todos os dados
	minikube -p $(PROFILE) delete
