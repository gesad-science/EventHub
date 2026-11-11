from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    database_url: str = "postgresql+psycopg://catalog:catalog@localhost:5433/catalog"
    enable_legacy_seats_api: bool = False
    rabbitmq_host: str = "rabbitmq"
    rabbitmq_amqp_port: int = 5672
    rabbitmq_user: str = "eventhub"
    rabbitmq_password: str = ""
    outbox_poll_seconds: float = 1.0


settings = Settings()
