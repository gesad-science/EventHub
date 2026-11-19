"""CouchDB: uma cobranca, inbox, outbox e leases no mesmo documento atomico."""
import asyncio
import hashlib
import json
import uuid
from collections.abc import Callable
from datetime import datetime
from typing import TypeVar
from urllib.parse import quote

import httpx
from pydantic import BaseModel, ConfigDict, Field

from .domain import Action, Status

T = TypeVar("T")


class StorageUnavailable(Exception):
    pass


class PaymentRecord(BaseModel):
    model_config = ConfigDict(validate_assignment=True)

    id: uuid.UUID
    registration_id: str
    user_id: uuid.UUID
    activity_id: str | None = None
    event_id: str | None = None
    org_id: uuid.UUID | None = None
    amount_cents: int = Field(gt=0)
    currency: str
    description: str | None = None
    status: Status = Status.PENDING
    failure_reason: str | None = None
    provider_checkout_id: str | None = None
    checkout_url: str | None = None
    card_last4: str | None = None
    provider_refund_id: str | None = None
    expires_at: datetime
    confirmed_at: datetime | None = None
    refunded_at: datetime | None = None
    provider_action: Action | None = None
    next_sync_at: datetime | None = None
    sync_attempts: int = 0
    sync_token: str | None = None
    traceparent: str | None = None
    created_at: datetime
    updated_at: datetime


class PaymentDocument(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    doc_id: str = Field(alias="_id")
    revision: str | None = Field(default=None, alias="_rev")
    type: str = "payment"
    payment: PaymentRecord
    inbox: list[str] = Field(default_factory=list)
    outbox: list[dict] = Field(default_factory=list)
    relay_until: datetime | None = None
    relay_token: str | None = None


def document_id(registration_id: str) -> str:
    return "payment:" + hashlib.sha256(registration_id.encode()).hexdigest()


class PaymentStore:
    def __init__(self, url: str, database: str, user: str, password: str, *, transport=None):
        if not database or not database[0].islower() or "/" in database:
            raise ValueError("Nome de banco CouchDB invalido")
        self.database = database
        self.user = user
        self.client = httpx.AsyncClient(
            base_url=url.rstrip("/") + "/", auth=(user, password), timeout=10, transport=transport,
        )
        self.path = quote(database, safe="")

    async def close(self) -> None:
        await self.client.aclose()

    async def request(self, method: str, path: str, *, allowed: tuple[int, ...] = (), **kwargs) -> httpx.Response:
        try:
            response = await self.client.request(method, path, **kwargs)
        except httpx.TransportError as error:
            raise StorageUnavailable("CouchDB do Payment indisponivel") from error
        if response.status_code not in allowed and response.is_error:
            raise StorageUnavailable(f"CouchDB do Payment respondeu HTTP {response.status_code}")
        return response

    async def initialize(self) -> None:
        await self.request("PUT", self.path, allowed=(412,))
        # Nenhum acesso anonimo, mesmo se a configuracao global do CouchDB mudar.
        await self.request("PUT", f"{self.path}/_security", json={
            "admins": {"names": [self.user], "roles": []},
            "members": {"names": [], "roles": ["payment"]},
        })
        views = {
            "by_id": "function(d){if(d.type==='payment')emit(d.payment.id,null);}",
            "by_user": "function(d){if(d.type==='payment')emit([d.payment.user_id,d.payment.created_at,d.payment.id],null);}",
            "by_org": "function(d){if(d.type==='payment'&&d.payment.org_id)emit([d.payment.org_id,d.payment.created_at,d.payment.id],null);}",
            "due": "function(d){if(d.type==='payment'&&d.payment.next_sync_at)emit(d.payment.next_sync_at,null);}",
            "outbox": "function(d){if(d.type==='payment'&&d.outbox.length)emit(d._id,null);}",
        }
        design_id = "_design/payments"
        desired = {"_id": design_id, "views": {name: {"map": code} for name, code in views.items()}}
        for _ in range(30):
            current = await self.request("GET", f"{self.path}/{design_id}", allowed=(404,))
            body = current.json() if current.status_code == 200 else {}
            if body.get("views") == desired["views"]:
                return
            result = await self.request("PUT", f"{self.path}/{design_id}",
                                        json={**desired, **({"_rev": body["_rev"]} if "_rev" in body else {})},
                                        allowed=(409,))
            if result.status_code != 409:
                return
        raise StorageUnavailable("Conflitos ao inicializar indices CouchDB")

    async def ready(self) -> None:
        await self.request("GET", self.path)

    async def load(self, doc_id: str) -> PaymentDocument | None:
        response = await self.request("GET", f"{self.path}/{quote(doc_id, safe='')}", allowed=(404,))
        return None if response.status_code == 404 else PaymentDocument.model_validate(response.json())

    async def save(self, document: PaymentDocument) -> bool:
        body = document.model_dump(mode="json", by_alias=True, exclude_none=False)
        if document.revision is None:
            body.pop("_rev")
        response = await self.request("PUT", f"{self.path}/{quote(document.doc_id, safe='')}",
                                      json=body, allowed=(409,))
        if response.status_code == 409:
            return False
        document.revision = response.json()["rev"]
        return True

    async def mutate(self, doc_id: str, change: Callable[[PaymentDocument], T]) -> T:
        for attempt in range(50):
            document = await self.load(doc_id)
            if document is None:
                raise StorageUnavailable("Cobranca desapareceu do CouchDB")
            result = change(document)
            if await self.save(document):
                return result
            await asyncio.sleep(min(0.002 * (attempt + 1), 0.05))
        raise StorageUnavailable("Limite de conflitos concorrentes no CouchDB")

    async def view(self, name: str, **params) -> list[PaymentDocument]:
        response = await self.request("GET", f"{self.path}/_design/payments/_view/{name}",
                                      params={"include_docs": "true", **params})
        return [PaymentDocument.model_validate(row["doc"]) for row in response.json()["rows"]]

    async def by_id(self, payment_id: uuid.UUID) -> PaymentDocument | None:
        documents = await self.view("by_id", key=json.dumps(str(payment_id)))
        return documents[0] if documents else None

    async def legacy_processed(self, event_id: str) -> bool:
        key = "processed:" + hashlib.sha256(event_id.encode()).hexdigest()
        response = await self.request("HEAD", f"{self.path}/{key}", allowed=(404,))
        return response.status_code == 200
