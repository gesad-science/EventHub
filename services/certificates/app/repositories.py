"""Repository + Unit of Work.

Os serviços de aplicação dependem só das interfaces abstratas (inversão de dependência);
a implementação SQLAlchemy fica aqui e os testes usam implementações em memória.
"""
from __future__ import annotations

import uuid
from abc import ABC, abstractmethod
from datetime import datetime

from sqlalchemy import select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, sessionmaker, undefer

from app.errors import DuplicateCertificate
from app.models import (
    Attendance, CatalogTarget, Certificate, OutboxEvent, ProcessedEvent, RegistrationProjection,
)

TERMINAL_TARGET_STATUSES = frozenset({"CANCELLED", "DELETED"})


# ---------- Interfaces ----------
class CertificateRepository(ABC):
    @abstractmethod
    def add(self, certificate: Certificate) -> None: ...

    @abstractmethod
    def get(self, certificate_id: uuid.UUID, with_image: bool = False) -> Certificate | None: ...

    @abstractmethod
    def find_by_code(self, code: str) -> Certificate | None: ...

    @abstractmethod
    def find_by_participant_and_target(self, participant_id: uuid.UUID,
                                       target_id: uuid.UUID) -> Certificate | None: ...

    @abstractmethod
    def code_exists(self, code: str) -> bool: ...

    @abstractmethod
    def list_by_participant(self, participant_id: uuid.UUID) -> list[Certificate]: ...

    @abstractmethod
    def list_by_organization(self, organization_id: uuid.UUID) -> list[Certificate]: ...


class TargetRepository(ABC):
    @abstractmethod
    def get(self, target_id: uuid.UUID) -> CatalogTarget | None: ...

    @abstractmethod
    def upsert(self, target: CatalogTarget) -> bool:
        """Grava se a versão for igual ou mais nova e o registro não for terminal."""


class AttendanceRepository(ABC):
    @abstractmethod
    def record(self, participant_id: uuid.UUID, target_id: uuid.UUID, checked_in_at: datetime) -> None: ...

    @abstractmethod
    def exists(self, participant_id: uuid.UUID, target_id: uuid.UUID) -> bool: ...


class RegistrationRepository(ABC):
    @abstractmethod
    def upsert(self, registration: RegistrationProjection) -> None: ...

    @abstractmethod
    def has_confirmed(self, participant_id: uuid.UUID, target_id: uuid.UUID) -> bool: ...


class OutboxRepository(ABC):
    @abstractmethod
    def add(self, event: OutboxEvent) -> None: ...


class InboxRepository(ABC):
    @abstractmethod
    def claim(self, event_id: uuid.UUID) -> bool:
        """True na primeira vez que o eventId é visto."""


class UnitOfWork(ABC):
    """Uma transação; confirma ao sair sem exceção e desfaz caso contrário."""

    certificates: CertificateRepository
    targets: TargetRepository
    attendances: AttendanceRepository
    registrations: RegistrationRepository
    outbox: OutboxRepository
    inbox: InboxRepository

    def __enter__(self) -> UnitOfWork:
        return self

    def __exit__(self, exc_type, exc, tb) -> None:
        if exc_type is None:
            self.commit()
        else:
            self.rollback()

    @abstractmethod
    def commit(self) -> None: ...

    @abstractmethod
    def rollback(self) -> None: ...


# ---------- SQLAlchemy ----------
class SqlCertificateRepository(CertificateRepository):
    def __init__(self, session: Session):
        self._session = session

    def add(self, certificate: Certificate) -> None:
        self._session.add(certificate)

    def get(self, certificate_id: uuid.UUID, with_image: bool = False) -> Certificate | None:
        stmt = select(Certificate).where(Certificate.id == certificate_id)
        if with_image:
            stmt = stmt.options(undefer(Certificate.image_png))
        return self._session.scalar(stmt)

    def find_by_code(self, code: str) -> Certificate | None:
        return self._session.scalar(select(Certificate).where(Certificate.code == code))

    def find_by_participant_and_target(self, participant_id, target_id) -> Certificate | None:
        return self._session.scalar(select(Certificate).where(
            Certificate.participant_id == participant_id, Certificate.target_id == target_id))

    def code_exists(self, code: str) -> bool:
        return self._session.scalar(select(Certificate.id).where(Certificate.code == code)) is not None

    def list_by_participant(self, participant_id) -> list[Certificate]:
        return list(self._session.scalars(select(Certificate).where(
            Certificate.participant_id == participant_id).order_by(Certificate.issued_at.desc())))

    def list_by_organization(self, organization_id) -> list[Certificate]:
        return list(self._session.scalars(select(Certificate).where(
            Certificate.organization_id == organization_id).order_by(Certificate.issued_at.desc())))


class SqlTargetRepository(TargetRepository):
    def __init__(self, session: Session):
        self._session = session

    def get(self, target_id: uuid.UUID) -> CatalogTarget | None:
        return self._session.get(CatalogTarget, target_id)

    def upsert(self, target: CatalogTarget) -> bool:
        values = {column.name: getattr(target, column.key) for column in CatalogTarget.__table__.columns}
        stmt = insert(CatalogTarget).values(**values)
        excluded = stmt.excluded
        stmt = stmt.on_conflict_do_update(
            index_elements=[CatalogTarget.id],
            set_={key: getattr(excluded, key) for key in values if key != "id"},
            # Cancelamento/exclusão é terminal; mensagens antigas não sobrescrevem as novas.
            where=(CatalogTarget.source_updated_at <= excluded.source_updated_at)
            & CatalogTarget.status.not_in(TERMINAL_TARGET_STATUSES),
        ).returning(CatalogTarget.id)
        saved = self._session.execute(stmt).first() is not None
        if saved and target.kind == "event":
            # Mantém o status do evento visto pelas atividades já conhecidas.
            self._session.execute(update(CatalogTarget).where(
                CatalogTarget.event_id == target.id, CatalogTarget.kind == "activity",
            ).values(event_status=target.status))
        self._session.expire_all()
        return saved


class SqlAttendanceRepository(AttendanceRepository):
    def __init__(self, session: Session):
        self._session = session

    def record(self, participant_id, target_id, checked_in_at) -> None:
        self._session.execute(insert(Attendance).values(
            participant_id=participant_id, target_id=target_id, checked_in_at=checked_in_at,
        ).on_conflict_do_nothing())

    def exists(self, participant_id, target_id) -> bool:
        return self._session.get(Attendance, (participant_id, target_id)) is not None


class SqlRegistrationRepository(RegistrationRepository):
    def __init__(self, session: Session):
        self._session = session

    def upsert(self, registration: RegistrationProjection) -> None:
        values = {column.name: getattr(registration, column.key)
                  for column in RegistrationProjection.__table__.columns}
        stmt = insert(RegistrationProjection).values(**values)
        self._session.execute(stmt.on_conflict_do_update(
            index_elements=[RegistrationProjection.id],
            set_={"status": stmt.excluded.status, "source_occurred_at": stmt.excluded.source_occurred_at},
            where=RegistrationProjection.source_occurred_at <= stmt.excluded.source_occurred_at,
        ))

    def has_confirmed(self, participant_id, target_id) -> bool:
        return self._session.scalar(select(RegistrationProjection.id).where(
            RegistrationProjection.participant_id == participant_id,
            RegistrationProjection.target_id == target_id,
            RegistrationProjection.status == "confirmed",
        ).limit(1)) is not None


class SqlOutboxRepository(OutboxRepository):
    def __init__(self, session: Session):
        self._session = session

    def add(self, event: OutboxEvent) -> None:
        self._session.add(event)


class SqlInboxRepository(InboxRepository):
    def __init__(self, session: Session):
        self._session = session

    def claim(self, event_id: uuid.UUID) -> bool:
        return self._session.execute(
            insert(ProcessedEvent).values(event_id=event_id)
            .on_conflict_do_nothing().returning(ProcessedEvent.event_id)
        ).first() is not None


class SqlUnitOfWork(UnitOfWork):
    def __init__(self, session_factory: sessionmaker):
        self._session_factory = session_factory

    def __enter__(self) -> SqlUnitOfWork:
        self.session = self._session_factory()
        self.certificates = SqlCertificateRepository(self.session)
        self.targets = SqlTargetRepository(self.session)
        self.attendances = SqlAttendanceRepository(self.session)
        self.registrations = SqlRegistrationRepository(self.session)
        self.outbox = SqlOutboxRepository(self.session)
        self.inbox = SqlInboxRepository(self.session)
        return self

    def __exit__(self, exc_type, exc, tb) -> None:
        try:
            super().__exit__(exc_type, exc, tb)
        finally:
            self.session.close()

    def commit(self) -> None:
        try:
            self.session.commit()
        except IntegrityError as error:
            self.session.rollback()
            if "uq_certificates_participant_target" in str(error.orig):
                raise DuplicateCertificate() from error
            raise

    def rollback(self) -> None:
        self.session.rollback()
