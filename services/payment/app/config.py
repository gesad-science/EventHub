from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    couchdb_url: str = "http://payment-couchdb:5984"
    couchdb_database: str = "payment"
    couchdb_user: str
    couchdb_password: str
    rabbitmq_url: str = "amqp://guest:guest@localhost:5672/"
    exchange: str = "eventhub.events"
    queue: str = "q.payment"

    provider_api_url: str = "http://fake-provider"
    provider_api_key: str
    provider_webhook_secret: str
    # O Registration espera no máximo 2 s pelo POST /payments; a chamada ao provedor precisa caber nisso.
    provider_timeout_seconds: float = 1.5
    webhook_tolerance_seconds: int = 300

    # Para onde o provedor manda o usuário depois do checkout. Aceita {registrationId} e {paymentId}.
    checkout_return_url: str = "http://localhost:8443/app/inscricoes"
    # Prazo padrão quando o Registration não manda expiresAt (mesmo TTL da reserva, 15 min).
    payment_ttl_seconds: int = 900
    # Folga depois do expiresAt antes do Payment expirar a cobrança sozinho. O normal é o
    # Registration expirar antes e avisar pelo evento registration.expired.
    expiration_grace_seconds: int = 120
    # De quanto em quanto tempo uma cobrança pendente é conferida no provedor (caso o webhook se perca).
    reconcile_interval_seconds: int = 60

    outbox_poll_seconds: float = 1.0
    worker_poll_seconds: float = 5.0
    log_level: str = "INFO"
