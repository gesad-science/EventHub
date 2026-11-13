import uuid
from dataclasses import dataclass, field

MANAGER_ROLES = frozenset({"organizer", "staff"})


@dataclass(frozen=True)
class Actor:
    """Identidade repassada pelo Traefik (X-User-Id, X-User-Roles, X-Org-Id)."""

    id: uuid.UUID
    roles: frozenset[str] = field(default_factory=frozenset)
    org_id: uuid.UUID | None = None

    @property
    def is_manager(self) -> bool:
        return self.org_id is not None and bool(self.roles & MANAGER_ROLES)

    def manages(self, organization_id: uuid.UUID) -> bool:
        """RN07: organizador só administra a própria organização."""
        return self.is_manager and self.org_id == organization_id
