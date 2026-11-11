import uuid
from typing import Annotated

from fastapi import APIRouter, Depends, Header, Query, Request, Response

from ..domain import Status
from ..identity import Caller, get_caller
from ..problem import PROBLEM_SCHEMA, Problem
from ..provider import ProviderUnavailable
from ..schemas import CreatePaymentRequest, PaymentOut
from ..service import InvalidRequest, PaymentConflict, PaymentService

router = APIRouter(tags=["payments"])


def get_service(request: Request) -> PaymentService:
    return request.app.state.service


Service = Annotated[PaymentService, Depends(get_service)]
CurrentCaller = Annotated[Caller, Depends(get_caller)]


@router.post(
    "/payments",
    status_code=201,
    response_model=PaymentOut,
    summary="Cria a cobrança de uma inscrição (uso interno: só o Registration chama, não passa pelo gateway)",
    responses={
        200: {"description": "Já existia cobrança para a inscrição (retry idempotente)", "model": PaymentOut},
        409: {"description": "Cobrança existente com outros dados ou já finalizada", **PROBLEM_SCHEMA},
        422: {"description": "Dados inválidos", **PROBLEM_SCHEMA},
        503: {"description": "Provedor de pagamento indisponível", **PROBLEM_SCHEMA},
    },
)
async def create_payment(
    body: CreatePaymentRequest,
    response: Response,
    service: Service,
    traceparent: Annotated[str | None, Header()] = None,
):
    """Idempotente por `registrationId`: repetir a chamada devolve a mesma cobrança (200) com o mesmo
    `checkoutUrl`. A resposta não confirma nada: o resultado chega depois pelo evento
    `payment.confirmed` ou `payment.declined`."""
    try:
        row, created = await service.create(body, traceparent)
    except PaymentConflict as err:
        raise Problem(409, "Conflict", str(err)) from err
    except InvalidRequest as err:
        raise Problem(422, "Unprocessable Content", str(err)) from err
    except ProviderUnavailable as err:
        raise Problem(503, "Service Unavailable", "provedor de pagamento indisponível", {"retry-after": "5"}) from err
    response.status_code = 201 if created else 200
    return PaymentOut.from_row(row)


@router.get(
    "/payments",
    response_model=list[PaymentOut],
    summary="Lista as cobranças visíveis (próprias; organizer/staff também as da organização)",
    responses={401: PROBLEM_SCHEMA},
)
async def list_payments(
    service: Service,
    caller: CurrentCaller,
    registration_id: Annotated[str | None, Query(alias="registrationId", max_length=64)] = None,
    status: Status | None = None,
    limit: Annotated[int, Query(ge=1, le=100)] = 50,
    offset: Annotated[int, Query(ge=0)] = 0,
):
    rows = await service.list_visible(
        caller, registration_id=registration_id, status=status, limit=limit, offset=offset
    )
    return [PaymentOut.from_row(r) for r in rows]


@router.get(
    "/payments/{payment_id}",
    response_model=PaymentOut,
    summary="Consulta uma cobrança",
    responses={401: PROBLEM_SCHEMA, 404: PROBLEM_SCHEMA},
)
async def get_payment(payment_id: uuid.UUID, service: Service, caller: CurrentCaller):
    row = await service.get_visible(payment_id, caller)
    if row is None:
        # Cobrança de outra pessoa também dá 404, para não revelar que existe.
        raise Problem(404, "Not Found", "cobrança não encontrada")
    return PaymentOut.from_row(row)
