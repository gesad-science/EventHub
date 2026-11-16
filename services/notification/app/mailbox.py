from email.headerregistry import Address
from typing import Annotated

from pydantic import AfterValidator, StringConstraints


def validate_mailbox(value: str) -> str:
    if any(ord(character) < 32 for character in value):
        raise ValueError("Endereco de e-mail invalido")
    address = Address(addr_spec=value)
    if not address.username or not address.domain:
        raise ValueError("Endereco de e-mail incompleto")
    return value


# Address validates a single mailbox, including the project's local demo domain.
Mailbox = Annotated[str, StringConstraints(min_length=3, max_length=320), AfterValidator(validate_mailbox)]
