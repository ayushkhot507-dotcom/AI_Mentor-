from abc import ABC, abstractmethod


class ProviderError(Exception):
    def __init__(self, message: str, retryable: bool = True):
        super().__init__(message)
        self.retryable = retryable


class Provider(ABC):
    name = "base"

    @abstractmethod
    def generate(self, prompt: str, task: str, timeout: float) -> dict:
        """Return raw provider JSON within `timeout` seconds. Validation happens in the generation layer."""
