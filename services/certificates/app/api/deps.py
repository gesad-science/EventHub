import re
import uuid

from fastapi import Header, Request

from app.actor import Actor
from app.container import Container
from app.errors import Unauthorized

_UUID = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)


def container(request: Request) -> Container:
    return request.app.state.container


def current_actor(x_user_id: str | None = Header(None, include_in_schema=False),
                  x_user_roles: str | None = Header(None, include_in_schema=False),
                  x_org_id: str | None = Header(None, include_in_schema=False)) -> Actor:
    """Identidade injetada pelo Traefik/auth-verifier (o cliente não consegue forjar: strip-identity-headers)."""
    if not x_user_id or not _UUID.match(x_user_id):
        raise Unauthorized("Usuário não autenticado.")
    org = uuid.UUID(x_org_id) if x_org_id and _UUID.match(x_org_id) else None
    roles = frozenset(role.strip() for role in (x_user_roles or "").split(",") if role.strip())
    return Actor(id=uuid.UUID(x_user_id), roles=roles, org_id=org)
