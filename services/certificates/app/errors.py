"""Erros de domínio. A camada HTTP traduz cada um para application/problem+json."""


class DomainError(Exception):
    status_code = 400

    def __init__(self, detail: str, errors: list[str] | None = None):
        super().__init__(detail)
        self.detail = detail
        self.errors = errors or []


class Unauthorized(DomainError):
    status_code = 401


class Forbidden(DomainError):
    status_code = 403


class NotFound(DomainError):
    status_code = 404


class NotEligible(DomainError):
    """RN06: participante ou atividade ainda não cumprem os critérios."""

    status_code = 409


class CatalogNotSynced(DomainError):
    """A cópia local do Catalog ainda não recebeu a atividade (consistência eventual)."""

    status_code = 503


class DuplicateCertificate(Exception):
    """Corrida entre emissões concorrentes do mesmo par participante/alvo."""
