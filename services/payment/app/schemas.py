import uuid
from datetime import datetime

from pydantic import AwareDatetime, BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel

from .domain import Status
from .db import PaymentRecord

ID_PATTERN = r"^[A-Za-z0-9_-]+$"


class CamelModel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)


class CreatePaymentRequest(CamelModel):
    registration_id: str = Field(min_length=1, max_length=64, pattern=ID_PATTERN)
    user_id: uuid.UUID
    amount_cents: int = Field(gt=0, le=100_000_000, description="Valor em centavos (R$ 89,90 = 8990)")
    currency: str = Field("BRL", pattern=r"^[A-Z]{3}$")
    activity_id: str | None = Field(None, max_length=64, pattern=ID_PATTERN)
    event_id: str | None = Field(None, max_length=64, pattern=ID_PATTERN)
    org_id: uuid.UUID | None = Field(None, description="Organização dona do evento (RN07: organizadores veem as cobranças)")
    description: str | None = Field(None, max_length=200, description="Texto mostrado no checkout")
    expires_at: AwareDatetime | None = Field(
        None, description="Fim da reserva (PENDING_PAYMENT). Sem ele, agora + PAYMENT_TTL_SECONDS"
    )


class PaymentOut(CamelModel):
    id: uuid.UUID
    registration_id: str
    user_id: uuid.UUID
    activity_id: str | None
    event_id: str | None
    org_id: uuid.UUID | None
    amount_cents: int
    currency: str
    description: str | None
    status: Status
    failure_reason: str | None
    checkout_url: str | None = Field(description="Página de pagamento do provedor; só enquanto PENDING")
    card_last4: str | None
    expires_at: datetime
    confirmed_at: datetime | None
    refunded_at: datetime | None
    created_at: datetime
    updated_at: datetime

    @classmethod
    def from_row(cls, row: PaymentRecord) -> "PaymentOut":
        data = row.model_dump(include=set(cls.model_fields))
        if row.status != Status.PENDING:
            data["checkout_url"] = None
        return cls(**data)


class ProviderEventData(CamelModel):
    checkout_id: str
    reference: str
    status: str
    reason: str | None = None
    amount_cents: int
    currency: str
    card_last4: str | None = None


class ProviderEvent(CamelModel):
    id: str = Field(min_length=1, max_length=100)
    type: str
    created_at: datetime | None = None
    data: ProviderEventData


class WebhookAck(BaseModel):
    received: bool = True
    outcome: str
