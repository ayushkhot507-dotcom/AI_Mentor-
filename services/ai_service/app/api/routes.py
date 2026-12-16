from fastapi import APIRouter, Header
from fastapi.responses import JSONResponse

from ..generation import GenerationError, ValidationError, generate
from ..schemas import GenerationRequest

router = APIRouter()


@router.post("/generate/{task}")
def generate_content(
    task: str,
    request: GenerationRequest,
    x_request_timeout_ms: int | None = Header(default=None),
):
    """One route per generated artefact; the path task is authoritative."""
    normalized = request.model_copy(update={"task": task})
    # The API sends what is left of its own deadline; stop when it stops waiting.
    budget = x_request_timeout_ms / 1000 if x_request_timeout_ms and x_request_timeout_ms > 0 else None
    try:
        return generate(normalized, budget)
    except ValidationError as exc:
        return JSONResponse(
            status_code=422,
            content={
                "success": False,
                "error": {"code": "AI_VALIDATION_ERROR", "message": str(exc), "details": []},
            },
        )
    except GenerationError as exc:
        return JSONResponse(
            status_code=503,
            content={
                "success": False,
                "error": {
                    "code": "SERVICE_UNAVAILABLE",
                    "message": str(exc),
                    "details": exc.details,
                },
            },
        )
