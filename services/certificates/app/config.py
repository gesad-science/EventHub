from enum import Enum

from pydantic_settings import BaseSettings


class EligibilityMode(str, Enum):
    """Critério de presença exigido pela RN06 (escolhido por configuração)."""

    ATTENDANCE = "attendance"      # exige check-in registrado (attendance.checked_in)
    REGISTRATION = "registration"  # exige inscrição confirmada (enquanto o Checkin não existe)


class Settings(BaseSettings):
    database_url: str = "postgresql+psycopg://certificates:certificates@localhost:5432/certificates"
    rabbitmq_host: str = "rabbitmq"
    rabbitmq_amqp_port: int = 5672
    rabbitmq_user: str = "eventhub"
    rabbitmq_password: str = ""
    messaging_enabled: bool = True
    outbox_poll_seconds: float = 1.0
    consumer_poll_seconds: float = 0.25

    eligibility_mode: EligibilityMode = EligibilityMode.ATTENDANCE
    code_prefix: str = "EH"
    # URL pública impressa no certificado para validação por terceiros.
    public_base_url: str = "http://localhost:8080"


settings = Settings()
