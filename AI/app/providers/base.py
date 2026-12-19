"""The provider interface: one structured completion for the lead brief, and the typed failures it may raise."""

from dataclasses import dataclass
from typing import Any, Protocol

from app.lead_brief.models import LeadBriefRequest


@dataclass(frozen=True)
class Completion:
    text: str
    input_tokens: int
    output_tokens: int
    model: str
    # Time until the first output token, when the provider reports it (Ollama: model load + prompt processing).
    first_token_ms: int | None = None


class ProviderTimeoutError(Exception):
    """The call ran out of time. Never retried: a timed-out call has already used its whole budget."""


class ProviderRateLimitedError(Exception):
    """The provider said 429. Express turns this into AI_RATE_LIMITED."""

    def __init__(self, message: str = "", retry_after: float | None = None) -> None:
        super().__init__(message)
        # Seconds the provider asked us to wait (its retry-after header), when it said.
        self.retry_after = retry_after


class ProviderError(Exception):
    """Anything else (unreachable, 5xx, model not installed). Messages never carry request content or keys."""


class ProviderUnavailableError(ProviderError):
    """The provider is down or unreachable (a 5xx, a refused connection). A fallback provider may take over."""


class Provider(Protocol):
    name: str
    model: str

    async def complete(
        self,
        *,
        request: LeadBriefRequest,
        system: str,
        messages: list[dict[str, str]],
        schema: dict[str, Any],
        timeout_ms: int,
    ) -> Completion:
        """`timeout_ms`: this attempt's limit (the per-attempt limit, or less near the caller's deadline)."""
        ...

    async def agent_step(
        self, *, request: Any, system: str, messages: list[dict[str, str]], timeout_ms: int
    ) -> Completion:
        """One agent planning step: JSON text, tool calls or an answer (app/agent/models.py::ModelOutput)."""
        ...
