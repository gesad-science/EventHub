"""Máquina de estados da cobrança. Funções puras: quem chama aplica a transição no banco."""

from dataclasses import dataclass
from enum import StrEnum


class Status(StrEnum):
    PENDING = "PENDING"
    CONFIRMED = "CONFIRMED"
    DECLINED = "DECLINED"
    EXPIRED = "EXPIRED"
    CANCELLED = "CANCELLED"
    REFUND_PENDING = "REFUND_PENDING"
    REFUNDED = "REFUNDED"


class Action(StrEnum):
    """Chamada pendente ao provedor, executada pelo worker fora da transação (com retry)."""

    CANCEL = "cancel"
    REFUND = "refund"


class RegistrationFact(StrEnum):
    EXPIRED = "registration.expired"
    CANCELLED = "registration.cancelled"
    DECLINED = "registration.declined"
    REFUND_REQUESTED = "registration.refund_requested"


CONFIRMED_EVENT = "payment.confirmed"
DECLINED_EVENT = "payment.declined"
REFUNDED_EVENT = "payment.refunded"


@dataclass(frozen=True)
class Transition:
    status: Status
    event: str | None = None
    action: Action | None = None
    late: bool = False


def on_provider_result(current: Status, approved: bool) -> Transition | None:
    """Resultado do checkout (webhook ou reconciliação). None = nada a fazer (duplicado ou fora de ordem)."""
    if approved:
        if current is Status.PENDING:
            return Transition(Status.CONFIRMED, event=CONFIRMED_EVENT)
        # Pagou depois de a reserva expirar: o dinheiro entrou, então a cobrança é confirmada e o
        # Registration decide (confirma se ainda houver vaga, senão pede o estorno).
        if current is Status.EXPIRED:
            return Transition(Status.CONFIRMED, event=CONFIRMED_EVENT, late=True)
        # Pagou depois de cancelar a inscrição: não há o que confirmar, estorna direto.
        if current is Status.CANCELLED:
            return Transition(Status.REFUND_PENDING, action=Action.REFUND, late=True)
        return None
    if current is Status.PENDING:
        return Transition(Status.DECLINED, event=DECLINED_EVENT)
    return None


def on_registration_fact(current: Status, fact: RegistrationFact) -> Transition | None:
    """Eventos do Registration consumidos da fila q.payment."""
    if fact is RegistrationFact.EXPIRED:
        if current is Status.PENDING:
            return Transition(Status.EXPIRED, action=Action.CANCEL)
        # Se já está CONFIRMED, o payment.confirmed está a caminho do Registration, que decide.
        return None
    if fact is RegistrationFact.CANCELLED:
        if current is Status.PENDING:
            return Transition(Status.CANCELLED, action=Action.CANCEL)
        if current is Status.CONFIRMED:
            return Transition(Status.REFUND_PENDING, action=Action.REFUND)
        return None
    if fact is RegistrationFact.DECLINED:
        # Compensação da saga (Payment indisponível no meio da requisição, evento pai recusado, Catalog
        # recusou): fecha o checkout. Se já estava pago, o Registration publica refund_requested.
        if current is Status.PENDING:
            return Transition(Status.CANCELLED, action=Action.CANCEL)
        return None
    if current is Status.CONFIRMED:
        return Transition(Status.REFUND_PENDING, action=Action.REFUND)
    return None


def on_refund_completed(current: Status) -> Transition | None:
    if current is Status.REFUND_PENDING:
        return Transition(Status.REFUNDED, event=REFUNDED_EVENT)
    return None


def on_deadline_passed(current: Status) -> Transition | None:
    """Cobrança pendente que passou do prazo sem o Registration avisar (rede de segurança)."""
    if current is Status.PENDING:
        return Transition(Status.EXPIRED, action=Action.CANCEL)
    return None
