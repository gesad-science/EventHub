from pydantic import Field
from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    database_url: str = "postgresql+psycopg://reports@localhost:5432/reports"
    rabbitmq_host: str = "rabbitmq"
    rabbitmq_amqp_port: int = 5672
    rabbitmq_user: str = "eventhub"
    rabbitmq_password: str = ""
    messaging_enabled: bool = True
    consumer_poll_seconds: float = Field(0.1, gt=0)


settings = Settings()
