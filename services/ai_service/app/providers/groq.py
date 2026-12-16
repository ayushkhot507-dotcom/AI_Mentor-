import json

import httpx

from ..config import settings
from .base import Provider, ProviderError


class GroqProvider(Provider):
    """Backup provider used when Gemini still fails after all retries (AI-08)."""

    name = "groq"
    endpoint = "https://api.groq.com/openai/v1/chat/completions"

    def generate(self, prompt: str, task: str, timeout: float) -> dict:
        if not settings.groq_api_key:
            raise ProviderError("GROQ_API_KEY is not configured", retryable=False)
        try:
            response = httpx.post(
                self.endpoint,
                headers={"Authorization": f"Bearer {settings.groq_api_key}"},
                json={
                    "model": settings.groq_model,
                    "messages": [{"role": "user", "content": prompt}],
                    "response_format": {"type": "json_object"},
                },
                timeout=timeout,
            )
            response.raise_for_status()
            text = response.json()["choices"][0]["message"]["content"]
        except (httpx.HTTPError, KeyError, IndexError) as exc:
            raise ProviderError(f"Groq request failed: {exc}") from exc
        try:
            return json.loads(text)
        except json.JSONDecodeError as exc:
            raise ProviderError("Groq returned invalid JSON") from exc
