import time
from dataclasses import dataclass, field

from ..config import settings
from ..providers import get_backup, get_primary
from ..schemas import GenerationRequest, GenerationResult
from ..prompts import build_prompt
from .safety import check_safety
from .validator import validate_payload


class GenerationError(Exception):
    def __init__(self, message: str, details: list[str] | None = None):
        super().__init__(message)
        self.details = details or []


@dataclass
class _AttemptLog:
    failures: list[str] = field(default_factory=list)


def generate(request: GenerationRequest, budget_seconds: float | None = None) -> GenerationResult:
    """Retry 3 times, switch to backup, then show a friendly failure (AI-07 to AI-09).

    Every attempt shares one time budget (NFR-03): the caller's deadline, capped at the
    service limit, so retries stop once nobody is waiting for the answer.
    """
    prompt = build_prompt(request)
    log = _AttemptLog()
    budget = min(budget_seconds or settings.timeout_seconds, settings.timeout_seconds)
    deadline = time.monotonic() + budget

    for provider in (get_primary(), get_backup()):
        for _ in range(settings.max_retries + 1):
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise GenerationError("Try again in a moment", log.failures + ["time budget spent"])
            try:
                raw = provider.generate(prompt, request.task, timeout=remaining)
                data = validate_payload(request.task, raw)
                check_safety(data)
                return GenerationResult(
                    success=True,
                    data=data,
                    prompt_version=request.prompt_version,
                    provider=provider.name,
                )
            except Exception as exc:  # noqa: BLE001 - all generation failures are retryable
                log.failures.append(f"{provider.name}: {exc}")
                if not getattr(exc, "retryable", True):
                    break

    raise GenerationError("Try again in a moment", log.failures)
