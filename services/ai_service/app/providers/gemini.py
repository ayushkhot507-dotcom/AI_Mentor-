import httpx

from ..config import settings
from .base import Provider, ProviderError


class GeminiProvider(Provider):
    """Primary provider. Uses a plain HTTP call behind the shared provider interface."""

    name = "gemini"
    endpoint = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"

    def generate(self, prompt: str, task: str, timeout: float) -> dict:
        if not settings.gemini_api_key:
            raise ProviderError("GEMINI_API_KEY is not configured", retryable=False)
        url = self.endpoint.format(model=settings.gemini_model)
        try:
            # Key in a header, not the URL: httpx error messages quote the URL.
            response = httpx.post(
                url,
                headers={"x-goog-api-key": settings.gemini_api_key},
                json={"contents": [{"parts": [{"text": prompt}]}]},
                timeout=timeout,
            )
            response.raise_for_status()
            text = response.json()["candidates"][0]["content"]["parts"][0]["text"]
        except (httpx.HTTPError, KeyError, IndexError) as exc:
            raise ProviderError(f"Gemini request failed: {exc}") from exc
        import json

        try:
            return json.loads(text)
        except json.JSONDecodeError as exc:
            raise ProviderError("Gemini returned invalid JSON") from exc
