"""Códigos de autenticação dos certificados.

Formato: `EH-XXXX-XXXX-XXXX`, alfabeto Crockford Base32 (sem I, L, O, U, que confundem na
leitura). São 11 símbolos aleatórios (`secrets`, 55 bits) e 1 dígito verificador Luhn mod 32,
que rejeita erros de digitação sem consultar o banco.
"""
from __future__ import annotations

import re
import secrets
from abc import ABC, abstractmethod

ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
_INDEX = {symbol: index for index, symbol in enumerate(ALPHABET)}
# Leitura tolerante (Crockford): O→0, I/L→1.
_ALIASES = str.maketrans({"O": "0", "I": "1", "L": "1"})
_SEPARATORS = re.compile(r"[\s\-_]")


def luhn_mod_n_check(payload: str) -> str:
    """Dígito verificador Luhn mod N sobre o alfabeto."""
    n = len(ALPHABET)
    factor, total = 2, 0
    for symbol in reversed(payload):
        addend = factor * _INDEX[symbol]
        factor = 1 if factor == 2 else 2
        total += addend // n + addend % n
    return ALPHABET[(n - total % n) % n]


class CodeGenerator(ABC):
    @abstractmethod
    def generate(self) -> str: ...

    @abstractmethod
    def normalize(self, raw: str) -> str | None:
        """Forma canônica do código, ou None se o formato/dígito verificador é inválido."""


class CrockfordCodeGenerator(CodeGenerator):
    RANDOM_LENGTH = 11

    def __init__(self, prefix: str = "EH"):
        self.prefix = prefix.upper()

    def generate(self) -> str:
        payload = "".join(secrets.choice(ALPHABET) for _ in range(self.RANDOM_LENGTH))
        return self._format(payload + luhn_mod_n_check(payload))

    def normalize(self, raw: str) -> str | None:
        compact = _SEPARATORS.sub("", raw or "").upper()
        if compact.startswith(self.prefix):
            compact = compact[len(self.prefix):]
        compact = compact.translate(_ALIASES)
        if len(compact) != self.RANDOM_LENGTH + 1 or any(symbol not in _INDEX for symbol in compact):
            return None
        if luhn_mod_n_check(compact[:-1]) != compact[-1]:
            return None
        return self._format(compact)

    def _format(self, compact: str) -> str:
        groups = [compact[i:i + 4] for i in range(0, len(compact), 4)]
        return "-".join([self.prefix, *groups])
