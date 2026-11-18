from fastapi import APIRouter, Request

router = APIRouter(include_in_schema=False)


@router.get("/health")
async def health():
    return {"status": "ok"}


@router.get("/health/ready")
async def ready(request: Request):
    """Só depende do banco: com o RabbitMQ fora, as cobranças continuam e os eventos ficam no outbox."""
    await request.app.state.store.ready()
    broker = getattr(request.app.state, "broker", None)
    return {"status": "ok", "broker": "connected" if broker and broker.ready else "disconnected"}
