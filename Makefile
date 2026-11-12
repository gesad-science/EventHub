PROFILE ?= eventhub
NS := eventhub
export MINIKUBE_PROFILE := $(PROFILE)

.PHONY: up build deploy smoke smoke-catalog smoke-organizer test-catalog-events seed-catalog port-forward dashboard rabbitmq-ui psql db-bootstrap logs status test down destroy

up:            ## cluster + Traefik + imagens + manifests
	./scripts/up.sh

build:         ## rebuilda as imagens e reinicia os deployments
	./scripts/build-images.sh
	kubectl -n $(NS) rollout restart deployment/identity deployment/auth-verifier deployment/catalog-service

deploy:        ## reaplica os manifests
	kubectl apply -k infra/k8s

smoke:         ## teste ponta a ponta pelo gateway
	./scripts/smoke.sh
	$(MAKE) smoke-catalog

smoke-catalog: ## testes do catálogo, autenticação e isolamento pelo gateway
	python3 services/catalog-service/test_gateway.py

smoke-organizer: ## testa cadastro de organizador e isolamento pelo gateway
	node scripts/test-organizer-registration.mjs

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

psql:          ## psql como superusuário
	kubectl -n $(NS) exec -it statefulset/postgres -- psql -U postgres

db-bootstrap:  ## recria bancos/usuários que faltarem (ao adicionar um serviço)
	kubectl -n $(NS) exec statefulset/postgres -- /docker-entrypoint-initdb.d/init-databases.sh

logs:          ## logs de todas as réplicas de um serviço: make logs s=identity
	@test -n "$(s)" || { echo "uso: make logs s=<serviço>  (identity, auth-verifier, catalog-service, traefik, postgres, rabbitmq, whoami)"; exit 1; }
	kubectl -n $(NS) logs -f -l app=$(s) --all-containers --prefix --max-log-requests 10

status:
	kubectl -n $(NS) get pods,svc,ingressroute

test:
	cd services/auth-verifier && yarn test

down:          ## para o cluster (mantém os dados)
	minikube -p $(PROFILE) stop

destroy:       ## apaga o cluster e todos os dados
	minikube -p $(PROFILE) delete
