"""RN06 — regras de elegibilidade (padrão Specification + Composite).

Cada regra devolve o motivo da recusa ou None. `AllOf` combina regras e acumula todos os
motivos, que voltam ao organizador na resposta 409. O critério de presença é uma
estratégia escolhida por configuração (`EligibilityPolicyFactory`).
"""
from __future__ import annotations

import uuid
from abc import ABC, abstractmethod
from dataclasses import dataclass
from datetime import datetime

from app.config import EligibilityMode
from app.models import CatalogTarget
from app.repositories import UnitOfWork
from app.utils import aware


@dataclass(frozen=True)
class EligibilityContext:
    uow: UnitOfWork
    participant_id: uuid.UUID
    target: CatalogTarget
    event: CatalogTarget | None
    now: datetime


class EligibilityRule(ABC):
    @abstractmethod
    def reason(self, ctx: EligibilityContext) -> str | None:
        """Motivo pelo qual o participante não é elegível; None se a regra é atendida."""

    def __and__(self, other: EligibilityRule) -> AllOf:
        return AllOf(self, other)


class AllOf(EligibilityRule):
    def __init__(self, *rules: EligibilityRule):
        self.rules: list[EligibilityRule] = []
        for rule in rules:
            self.rules.extend(rule.rules if isinstance(rule, AllOf) else [rule])

    def reason(self, ctx: EligibilityContext) -> str | None:
        reasons = self.reasons(ctx)
        return "; ".join(reasons) if reasons else None

    def reasons(self, ctx: EligibilityContext) -> list[str]:
        return [reason for rule in self.rules if (reason := rule.reason(ctx))]


class TargetNotCancelled(EligibilityRule):
    def reason(self, ctx: EligibilityContext) -> str | None:
        if ctx.target.status in ("CANCELLED", "DELETED"):
            return "A atividade foi cancelada."
        return None


class EventPublished(EligibilityRule):
    """O evento precisa ter sido publicado (rascunhos e cancelados nunca aconteceram)."""

    def reason(self, ctx: EligibilityContext) -> str | None:
        status = ctx.event.status if ctx.event is not None else (
            ctx.target.event_status if ctx.target.kind == "activity" else ctx.target.status)
        if status != "PUBLISHED":
            return "O evento não está publicado."
        return None


class TargetEnded(EligibilityRule):
    """RN06: emissão somente após o término do evento/atividade."""

    def reason(self, ctx: EligibilityContext) -> str | None:
        if aware(ctx.target.ends_at) > ctx.now:
            return "A atividade ainda não terminou."
        return None


class HasAttendance(EligibilityRule):
    """RN06: presença registrada pelo Checkin."""

    def reason(self, ctx: EligibilityContext) -> str | None:
        if not ctx.uow.attendances.exists(ctx.participant_id, ctx.target.id):
            return "O participante não tem presença registrada."
        return None


class HasConfirmedRegistration(EligibilityRule):
    def reason(self, ctx: EligibilityContext) -> str | None:
        if not ctx.uow.registrations.has_confirmed(ctx.participant_id, ctx.target.id):
            return "O participante não tem inscrição confirmada."
        return None


class EligibilityPolicyFactory:
    """Monta a política completa: regras fixas da atividade + critério de presença configurado."""

    _presence_rules: dict[EligibilityMode, type[EligibilityRule]] = {
        EligibilityMode.ATTENDANCE: HasAttendance,
        EligibilityMode.REGISTRATION: HasConfirmedRegistration,
    }

    @classmethod
    def create(cls, mode: EligibilityMode) -> AllOf:
        return TargetNotCancelled() & EventPublished() & TargetEnded() & cls._presence_rules[mode]()
