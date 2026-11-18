"""Identidade repassada pelo gateway (ForwardAuth do auth-verifier) nos headers X-User-*."""

import uuid
from dataclasses import dataclass
from typing import Annotated

from fastapi import Header

from .problem import Problem
from .db import PaymentRecord

ORG_ROLES = frozenset({"organizer", "staff"})


@dataclass(frozen=True)
class Caller:
    user_id: uuid.UUID
    roles: frozenset[str]
    org_id: uuid.UUID | None

    @property
    def is_org_member(self) -> bool:
        return self.org_id is not None and bool(self.roles & ORG_ROLES)

    def can_see(self, row: PaymentRecord) -> bool:
        """RN07: o participante vê as próprias cobranças; organizer/staff, as da sua organização."""
        if row.user_id == self.user_id:
            return True
        return self.is_org_member and row.org_id == self.org_id


def _uuid_or_none(value: str | None) -> uuid.UUID | None:
    try:
        return uuid.UUID(value) if value else None
    except ValueError:
        return None


def get_caller(
    x_user_id: Annotated[str | None, Header(include_in_schema=False)] = None,
    x_user_roles: Annotated[str | None, Header(include_in_schema=False)] = None,
    x_org_id: Annotated[str | None, Header(include_in_schema=False)] = None,
) -> Caller:
    user_id = _uuid_or_none(x_user_id)
    if user_id is None:
        raise Problem(401, "Unauthorized", "requisição sem identidade; use o gateway com um token válido")
    roles = frozenset(r.strip() for r in (x_user_roles or "").split(",") if r.strip())
    return Caller(user_id=user_id, roles=roles, org_id=_uuid_or_none(x_org_id))
