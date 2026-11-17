"""Regras de decisão do provedor simulado."""

import random
from dataclasses import dataclass

from .config import Mode

APPROVE_CARD = "4242424242424242"
DECLINE_CARD = "1111111111111111"


class InvalidCard(Exception):
    pass


@dataclass(frozen=True)
class Decision:
    status: str  # approved | declined | processing
    reason: str | None = None


def normalize_card(number: str) -> str:
    digits = "".join(ch for ch in number if not ch.isspace() and ch != "-")
    if not digits.isdigit() or not 13 <= len(digits) <= 19:
        raise InvalidCard("número de cartão inválido")
    return digits


def decide(mode: Mode, card_number: str, rng: random.Random | None = None) -> Decision:
    card = normalize_card(card_number)
    if mode is Mode.APPROVE:
        return Decision("approved")
    if mode is Mode.DECLINE:
        return Decision("declined", "card_declined")
    if mode is Mode.TIMEOUT:
        return Decision("processing")
    if mode is Mode.RANDOM:
        return Decision("approved") if (rng or random).random() < 0.5 else Decision("declined", "card_declined")
    if card == APPROVE_CARD:
        return Decision("approved")
    if card == DECLINE_CARD:
        return Decision("declined", "card_declined")
    raise InvalidCard("cartão de teste não reconhecido: use 4242 4242 4242 4242 (aprova) ou 1111 1111 1111 1111 (recusa)")
