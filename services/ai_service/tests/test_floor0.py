"""Floor 0: one time budget per request (NFR-03) and no API key in URLs or error text."""

import dataclasses
import time

import httpx
import pytest
from fastapi.testclient import TestClient

from app.config import settings
from app.generation import GenerationError, generate, orchestrator
from app.main import app
from app.providers import gemini
from app.providers.base import Provider, ProviderError
from app.schemas import GenerationRequest

BODY = {"task": "outline", "skillKey": "python", "level": 1, "promptVersion": "v1"}


class SlowFailing(Provider):
    name = "slow"

    def __init__(self, delay: float = 0.1):
        self.delay = delay
        self.timeouts: list[float] = []

    def generate(self, prompt: str, task: str, timeout: float) -> dict:
        self.timeouts.append(timeout)
        time.sleep(min(self.delay, timeout))
        raise ProviderError("still down")


@pytest.fixture
def slow(monkeypatch):
    provider = SlowFailing()
    monkeypatch.setattr(orchestrator, "get_primary", lambda: provider)
    monkeypatch.setattr(orchestrator, "get_backup", lambda: provider)
    return provider


def test_all_retries_fit_inside_one_budget(slow):
    started = time.monotonic()
    with pytest.raises(GenerationError):
        generate(GenerationRequest(**BODY), budget_seconds=0.25)
    assert time.monotonic() - started < 0.4
    assert len(slow.timeouts) < 2 * (settings.max_retries + 1)
    assert all(0 < t <= 0.25 for t in slow.timeouts)


def test_route_honours_the_callers_deadline(slow):
    started = time.monotonic()
    res = TestClient(app).post("/generate/outline", json=BODY, headers={"X-Request-Timeout-Ms": "250"})
    assert res.status_code == 503
    assert time.monotonic() - started < 0.5


def test_a_caller_cannot_raise_the_budget_past_the_service_limit(monkeypatch):
    fast = SlowFailing(delay=0)
    monkeypatch.setattr(orchestrator, "get_primary", lambda: fast)
    monkeypatch.setattr(orchestrator, "get_backup", lambda: fast)
    with pytest.raises(GenerationError):
        generate(GenerationRequest(**BODY), budget_seconds=10_000)
    assert max(fast.timeouts) <= settings.timeout_seconds


def test_gemini_key_stays_out_of_urls_and_errors(monkeypatch):
    seen: dict = {}

    def fake_post(url, **kwargs):
        seen.update(kwargs, url=url)
        raise httpx.ConnectError(f"cannot reach {url}")

    monkeypatch.setattr(gemini, "settings", dataclasses.replace(settings, gemini_api_key="SECRET-KEY"))
    monkeypatch.setattr(httpx, "post", fake_post)

    with pytest.raises(ProviderError) as exc:
        gemini.GeminiProvider().generate("prompt", "outline", timeout=1)

    assert "SECRET-KEY" not in seen["url"]
    assert "key" not in (seen.get("params") or {})
    assert seen["headers"]["x-goog-api-key"] == "SECRET-KEY"
    assert "SECRET-KEY" not in str(exc.value)
