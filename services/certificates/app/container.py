"""Composition root: o único lugar que conhece as implementações concretas."""
from __future__ import annotations

from dataclasses import dataclass, field

from sqlalchemy import create_engine
from sqlalchemy.engine import Engine
from sqlalchemy.orm import sessionmaker

from app.codes import CrockfordCodeGenerator
from app.config import Settings
from app.eligibility import EligibilityPolicyFactory
from app.messaging.broker import OutboxRelay, QueueConsumer, RabbitConnectionFactory
from app.messaging.envelope import OutboxWriter
from app.messaging.handlers import MessageDispatcher, default_handlers
from app.rendering import PillowCertificateRenderer
from app.repositories import SqlUnitOfWork
from app.services import CertificateQueryService, DeleteCertificateService, IssueCertificateService, ValidateCertificateService


@dataclass
class Container:
    settings: Settings
    engine: Engine
    issue: IssueCertificateService
    queries: CertificateQueryService
    validation: ValidateCertificateService
    dispatcher: MessageDispatcher
    delete: DeleteCertificateService
    workers: list = field(default_factory=list)

    @classmethod
    def build(cls, settings: Settings) -> Container:
        engine = create_engine(settings.database_url, pool_pre_ping=True)
        session_factory = sessionmaker(bind=engine, autoflush=True, expire_on_commit=False)

        def uow_factory():
            return SqlUnitOfWork(session_factory)

        codes = CrockfordCodeGenerator(settings.code_prefix)
        dispatcher = MessageDispatcher(uow_factory, default_handlers())
        container = cls(
            settings=settings,
            engine=engine,
            issue=IssueCertificateService(
                uow_factory, EligibilityPolicyFactory.create(settings.eligibility_mode), codes,
                PillowCertificateRenderer(), OutboxWriter(), settings.public_base_url,
            ),
            queries=CertificateQueryService(uow_factory),
            validation=ValidateCertificateService(uow_factory, codes),
            dispatcher=dispatcher,
            delete=DeleteCertificateService(uow_factory, OutboxWriter()),
        )
        if settings.messaging_enabled:
            connections = RabbitConnectionFactory(settings)
            container.workers = [
                OutboxRelay(connections, session_factory, settings.outbox_poll_seconds),
                QueueConsumer(connections, dispatcher, settings.consumer_poll_seconds),
            ]
        return container

    def start(self) -> None:
        for worker in self.workers:
            worker.start()

    def stop(self) -> None:
        for worker in self.workers:
            worker.stop()
        self.engine.dispose()
