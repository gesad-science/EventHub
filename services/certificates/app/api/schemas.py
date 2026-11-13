"""DTOs HTTP (camelCase, como o Registration e o frontend)."""
from __future__ import annotations

import uuid
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field
from pydantic.alias_generators import to_camel

from app.models import Certificate
from app.services import ValidationResult, validation_path


class CamelModel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True)


class IssueCertificateIn(CamelModel):
    participant_id: uuid.UUID
    target_id: uuid.UUID = Field(description="ID da atividade ou do evento no Catalog")


class CertificateTargetOut(CamelModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, from_attributes=True)
    id: uuid.UUID
    event_id: uuid.UUID
    kind: Literal["event", "activity"]
    title: str
    ends_at: datetime
    status: str


class CertificateCandidateOut(CamelModel):
    model_config = ConfigDict(alias_generator=to_camel, populate_by_name=True, from_attributes=True)
    id: uuid.UUID
    name: str
    email: str


class CertificateOut(CamelModel):
    id: uuid.UUID
    code: str
    status: Literal["available"] = "available"
    participant_id: uuid.UUID
    participant_name: str
    kind: str
    target_id: uuid.UUID
    event_id: uuid.UUID
    activity_id: uuid.UUID | None
    organization_id: uuid.UUID
    title: str
    event_title: str | None
    issued_at: datetime
    image_url: str
    validation_url: str
    image_sha256: str

    @classmethod
    def from_entity(cls, c: Certificate) -> CertificateOut:
        return cls(
            id=c.id, code=c.code, participant_id=c.participant_id, participant_name=c.participant_name,
            kind=c.target_kind, target_id=c.target_id, event_id=c.event_id,
            activity_id=c.target_id if c.target_kind == "activity" else None,
            organization_id=c.organization_id, title=c.title, event_title=c.event_title,
            issued_at=c.issued_at, image_url=f"/api/v1/certificates/{c.id}/image",
            validation_url=validation_path(c.code), image_sha256=c.image_sha256,
        )


class PublicCertificateOut(CamelModel):
    """O que um terceiro vê ao validar: sem IDs internos."""

    participant_name: str
    kind: str
    title: str
    event_title: str | None
    issued_at: datetime


class ValidationOut(CamelModel):
    code: str
    valid: bool
    certificate: PublicCertificateOut | None = None

    @classmethod
    def from_result(cls, result: ValidationResult) -> ValidationOut:
        c = result.certificate
        return cls(code=result.code, valid=result.valid, certificate=None if c is None else PublicCertificateOut(
            participant_name=c.participant_name, kind=c.target_kind, title=c.title,
            event_title=c.event_title, issued_at=c.issued_at))
