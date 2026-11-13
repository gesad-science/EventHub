"""Controllers finos: só HTTP (validação, status, serialização); a regra fica nos serviços."""
import uuid

from fastapi import APIRouter, Depends, Path, Response
from fastapi.responses import JSONResponse

from app.actor import Actor
from app.api.deps import container, current_actor
from app.api.schemas import CertificateOut, IssueCertificateIn, ValidationOut
from app.container import Container
from app.services import IssueCertificateCommand

PROBLEM = {"model": dict, "content": {"application/problem+json": {}}}

router = APIRouter(prefix="/api/v1/certificates", tags=["Certificados"])
public = APIRouter(prefix="/api/v1/public/certificates", tags=["Certificados — validação pública"])


@router.post("", response_model=CertificateOut, status_code=201,
             summary="Emite o certificado (organizador/staff) e gera a imagem",
             responses={200: {"description": "Já emitido: devolve o existente (idempotente)",
                              "model": CertificateOut},
                        403: PROBLEM, 404: PROBLEM, 409: PROBLEM, 503: PROBLEM})
def issue_certificate(body: IssueCertificateIn, actor: Actor = Depends(current_actor),
                      c: Container = Depends(container)):
    result = c.issue.execute(actor, IssueCertificateCommand(
        participant_id=body.participant_id, participant_name=body.participant_name,
        target_id=body.target_id))
    dto = CertificateOut.from_entity(result.certificate)
    return JSONResponse(dto.model_dump(mode="json", by_alias=True),
                        status_code=201 if result.created else 200,
                        headers={"Location": f"/api/v1/certificates/{dto.id}"})


@router.get("/me", response_model=list[CertificateOut], summary="Certificados do participante autenticado")
def list_mine(actor: Actor = Depends(current_actor), c: Container = Depends(container)):
    return [CertificateOut.from_entity(item) for item in c.queries.list_mine(actor)]


@router.get("/managed", response_model=list[CertificateOut], responses={403: PROBLEM},
            summary="Certificados emitidos pela organização do organizador")
def list_managed(actor: Actor = Depends(current_actor), c: Container = Depends(container)):
    return [CertificateOut.from_entity(item) for item in c.queries.list_managed(actor)]


@router.get("/{certificate_id}", response_model=CertificateOut, responses={404: PROBLEM},
            summary="Detalhes de um certificado (dono ou organizador)")
def get_certificate(certificate_id: uuid.UUID, actor: Actor = Depends(current_actor),
                    c: Container = Depends(container)):
    return CertificateOut.from_entity(c.queries.get(actor, certificate_id))


@router.get("/{certificate_id}/image", response_class=Response, responses={
    200: {"content": {"image/png": {}}, "description": "Imagem PNG do certificado"}, 404: PROBLEM},
    summary="Imagem do certificado (dono ou organizador)")
def get_image(certificate_id: uuid.UUID, actor: Actor = Depends(current_actor),
              c: Container = Depends(container)):
    certificate = c.queries.get(actor, certificate_id, with_image=True)
    return Response(certificate.image_png, media_type="image/png", headers={
        "Content-Disposition": f'inline; filename="certificado-{certificate.code}.png"',
        "Cache-Control": "private, max-age=86400, immutable",
        "ETag": f'"{certificate.image_sha256}"',
    })


@public.get("/validate/{code}", response_model=ValidationOut,
            summary="Valida um código de autenticação (público)",
            description="Retorna `valid: true` se o código pertence a um certificado emitido; "
                        "aceita minúsculas, espaços e hífens.")
def validate(code: str = Path(max_length=64), c: Container = Depends(container)):
    return ValidationOut.from_result(c.validation.validate(code))
