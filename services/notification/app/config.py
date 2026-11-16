from pydantic import Field, HttpUrl
from pydantic_settings import BaseSettings

from app.mailbox import Mailbox

class Settings(BaseSettings):
    database_url: str = "postgresql+psycopg://notification@localhost:5432/notification"
    rabbitmq_host: str = "rabbitmq"
    rabbitmq_amqp_port: int = 5672
    rabbitmq_user: str = "eventhub"
    rabbitmq_password: str = ""
    smtp_host: str = "mailpit"
    smtp_port: int = Field(1025, gt=0, le=65535)
    smtp_timeout_seconds: float = Field(5, gt=0, le=10)
    smtp_from: Mailbox = "noreply@eventhub.local"
    public_app_url: HttpUrl = HttpUrl("http://localhost:8443")
    public_gateway_url: HttpUrl = HttpUrl("http://localhost:8080")
    worker_poll_seconds: float = Field(0.5, gt=0)


settings = Settings()
