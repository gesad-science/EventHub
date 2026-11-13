"""Casos de uso. Cada classe tem uma responsabilidade e recebe as dependências no construtor."""
from __future__ import annotations

import hashlib
import logging
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime

from app.actor import Actor
from app.codes import CodeGenerator
from app.eligibility import AllOf, EligibilityContext
from app.errors import CatalogNotSynced, DuplicateCertificate, Forbidden, NotEligible, NotFound
from app.messaging.envelope import OutboxWriter
from app.models import Certificate, CatalogTarget, UserProfile
from app.rendering import CertificateContent, CertificateRenderer
from app.repositories import UnitOfWork
from app.utils import utcnow

logger = logging.getLogger("certificates.services")
UnitOfWorkFactory = Callable[[], UnitOfWork]
CERTIFICATE_ISSUED = "certificate.issued"


@dataclass(frozen=True)
class IssueCertificateCommand:
    participant_id: uuid.UUID
    target_id: uuid.UUID


@dataclass(frozen=True)
class IssueResult:
    certificate: Certificate
    created: bool


@dataclass(frozen=True)
class ValidationResult:
    code: str
    valid: bool
    certificate: Certificate | None = None


def validation_path(code: str) -> str:
    return f"/api/v1/public/certificates/validate/{code}"


def certificate_payload(certificate: Certificate) -> dict:
    """Contrato do evento certificate.issued (consumido pelo Notification)."""
    return {
        "certificateId": str(certificate.id),
        "code": certificate.code,
        "participantId": str(certificate.participant_id),
        "participantName": certificate.participant_name,
        "kind": certificate.target_kind,
        "targetId": str(certificate.target_id),
        "eventId": str(certificate.event_id),
        "organizationId": str(certificate.organization_id),
        "title": certificate.title,
        "eventTitle": certificate.event_title,
        "issuedAt": certificate.issued_at.isoformat(),
        "validationPath": validation_path(certificate.code),
    }


class IssueCertificateService:
    """POST /certificates: verifica RN06/RN07, gera código e imagem, grava e publica (outbox)."""

    MAX_ATTEMPTS = 3

    def __init__(self, uow_factory: UnitOfWorkFactory, policy: AllOf, codes: CodeGenerator,
                 renderer: CertificateRenderer, outbox: OutboxWriter, public_base_url: str,
                 clock: Callable[[], datetime] = utcnow):
        self._uow_factory = uow_factory
        self._policy = policy
        self._codes = codes
        self._renderer = renderer
        self._outbox = outbox
        self._public_base_url = public_base_url.rstrip("/")
        self._clock = clock

    def execute(self, actor: Actor, command: IssueCertificateCommand) -> IssueResult:
        if not actor.is_manager:
            raise Forbidden("Somente organizadores podem emitir certificados.")
        for _ in range(self.MAX_ATTEMPTS):
            try:
                return self._issue(actor, command)
            except DuplicateCertificate:
                # Outra requisição emitiu o mesmo certificado em paralelo: devolve o existente.
                logger.info("Emissão concorrente para %s/%s", command.participant_id, command.target_id)
        raise RuntimeError("Não foi possível emitir o certificado")

    def _issue(self, actor: Actor, command: IssueCertificateCommand) -> IssueResult:
        with self._uow_factory() as uow:
            target = uow.targets.get(command.target_id)
            if target is None:
                raise CatalogNotSynced("Atividade ainda não sincronizada com o catálogo. Tente novamente.")
            if not actor.manages(target.organization_id):
                raise NotFound("Atividade não encontrada.")

            existing = uow.certificates.find_by_participant_and_target(command.participant_id, target.id)
            if existing is not None:
                return IssueResult(existing, created=False)

            event = uow.targets.get(target.event_id) if target.kind == "activity" else None
            now = self._clock()
            reasons = self._policy.reasons(EligibilityContext(uow, command.participant_id, target, event, now))
            if not uow.registrations.has_confirmed(command.participant_id, target.id):
                reason = "O participante não tem inscrição confirmada."
                if reason not in reasons:
                    reasons.append(reason)
            if reasons:
                raise NotEligible("Participante não elegível para o certificado.", reasons)
            profile = uow.profiles.get(command.participant_id)
            if profile is None:
                raise CatalogNotSynced("Perfil do participante ainda não sincronizado com o Identity. Tente novamente.")

            code = self._unique_code(uow)
            content = CertificateContent(
                participant_name=profile.name, title=target.title, kind=target.kind,
                event_title=event.title if event else None, ended_at=target.ends_at, issued_at=now,
                code=code, validation_url=self._public_base_url + validation_path(code),
            )
            image = self._renderer.render(content)
            certificate = Certificate(
                id=uuid.uuid4(), code=code, participant_id=command.participant_id,
                participant_name=profile.name, target_id=target.id, target_kind=target.kind,
                event_id=target.event_id, organization_id=target.organization_id, title=target.title,
                event_title=content.event_title, target_ended_at=target.ends_at, issued_by=actor.id,
                issued_at=now, image_png=image, image_sha256=hashlib.sha256(image).hexdigest(),
            )
            uow.certificates.add(certificate)
            uow.outbox.add(self._outbox.build(CERTIFICATE_ISSUED, certificate.id, certificate_payload(certificate)))
            return IssueResult(certificate, created=True)

    def _unique_code(self, uow: UnitOfWork) -> str:
        for _ in range(10):
            code = self._codes.generate()
            if not uow.certificates.code_exists(code):
                return code
        raise RuntimeError("Espaço de códigos esgotado")


class DeleteCertificateService:
    def __init__(self, uow_factory: UnitOfWorkFactory, outbox: OutboxWriter):
        self._uow_factory = uow_factory
        self._outbox = outbox

    def execute(self, actor: Actor, certificate_id: uuid.UUID) -> None:
        if not actor.is_manager:
            raise Forbidden("Somente organizadores podem remover certificados.")
        with self._uow_factory() as uow:
            certificate = uow.certificates.remove(certificate_id, actor.org_id)
            if certificate is None:
                raise NotFound("Certificado não encontrado.")
            uow.outbox.add(self._outbox.build(
                "certificate.deleted", certificate.id, certificate_payload(certificate)))


class CertificateQueryService:
    """Consultas com autorização: dono do certificado ou organizador da organização (RN07)."""

    def __init__(self, uow_factory: UnitOfWorkFactory):
        self._uow_factory = uow_factory

    def list_mine(self, actor: Actor) -> list[Certificate]:
        with self._uow_factory() as uow:
            return uow.certificates.list_by_participant(actor.id)

    def targets(self, actor: Actor) -> list[CatalogTarget]:
        if not actor.is_manager:
            raise Forbidden("Acesso restrito a organizadores.")
        with self._uow_factory() as uow:
            return uow.targets.list_managed(actor.org_id)

    def candidates(self, actor: Actor, target_id: uuid.UUID) -> list[UserProfile]:
        if not actor.is_manager:
            raise Forbidden("Acesso restrito a organizadores.")
        with self._uow_factory() as uow:
            target = uow.targets.get(target_id)
            if target is None or not actor.manages(target.organization_id):
                raise NotFound("Evento ou atividade não encontrado.")
            return uow.profiles.candidates(target.id)

    def list_managed(self, actor: Actor) -> list[Certificate]:
        if not actor.is_manager:
            raise Forbidden("Acesso restrito a organizadores.")
        with self._uow_factory() as uow:
            return uow.certificates.list_by_organization(actor.org_id)

    def get(self, actor: Actor, certificate_id: uuid.UUID, with_image: bool = False) -> Certificate:
        with self._uow_factory() as uow:
            certificate = uow.certificates.get(certificate_id, with_image=with_image)
            if certificate is None or not self._can_read(actor, certificate):
                raise NotFound("Certificado não encontrado.")
            return certificate

    @staticmethod
    def _can_read(actor: Actor, certificate: Certificate) -> bool:
        return certificate.participant_id == actor.id or actor.manages(certificate.organization_id)


class ValidateCertificateService:
    """Validação pública por código: True se o código existe e foi emitido por este serviço."""

    def __init__(self, uow_factory: UnitOfWorkFactory, codes: CodeGenerator):
        self._uow_factory = uow_factory
        self._codes = codes

    def validate(self, raw_code: str) -> ValidationResult:
        code = self._codes.normalize(raw_code)
        if code is None:  # formato ou dígito verificador inválido: nem consulta o banco
            return ValidationResult(code=raw_code, valid=False)
        with self._uow_factory() as uow:
            certificate = uow.certificates.find_by_code(code)
        return ValidationResult(code=code, valid=certificate is not None, certificate=certificate)
