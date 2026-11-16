from enum import StrEnum

from pydantic_settings import BaseSettings


class Mode(StrEnum):
    CARD = "card"  # decide pelo número do cartão (4242... aprova, 1111... recusa)
    APPROVE = "approve"  # aprova qualquer cartão
    DECLINE = "decline"  # recusa qualquer cartão
    TIMEOUT = "timeout"  # aceita o cartão e nunca responde (sem webhook): a reserva expira
    RANDOM = "random"  # aprova ou recusa ao acaso


class Settings(BaseSettings):
    provider_mode: Mode = Mode.CARD
    provider_api_key: str
    provider_webhook_secret: str
    # Endpoint de webhook cadastrado "no painel do provedor". Passa pelo Traefik, como um sistema externo.
    webhook_url: str = "http://localhost:8080/webhooks/provider"
    webhook_max_attempts: int = 8
    webhook_timeout_seconds: float = 5.0
    # Endereço público em que o navegador alcança o checkout hospedado (gateway).
    public_url: str = "http://localhost:8080"
    # Atraso artificial na API (para simular provedor lento e estourar o timeout do Payment).
    provider_latency_ms: int = 0
    log_level: str = "INFO"
