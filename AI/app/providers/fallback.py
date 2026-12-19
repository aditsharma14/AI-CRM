"""FallbackProvider: the main provider first, a second one when the first is rate limited, too slow or down.

Only those three failures hand over. A 4xx (a bad key, a bad request) is the operator's to fix and a bad answer is the
validator's, so neither is hidden behind a second provider. Every hand-over is logged (a fixed line: names and a reason,
never content) and reported to `on_fallback`, which the service turns into the `provider_fallback_total` metric.

The first provider gets only `primary_share` of the time, so there is time left for the second when it hangs."""

import logging
import time
from collections.abc import AsyncIterator, Callable
from typing import Any

from app.lead_brief.models import LeadBriefRequest
from app.providers.base import (
    Completion,
    Provider,
    ProviderRateLimitedError,
    ProviderTimeoutError,
    ProviderUnavailableError,
)

log = logging.getLogger("app.providers")
MIN_FALLBACK_MS = 1000
HANDS_OVER = (ProviderRateLimitedError, ProviderTimeoutError, ProviderUnavailableError)


def _reason(err: Exception) -> str:
    if isinstance(err, ProviderRateLimitedError):
        return "rate_limited"
    if isinstance(err, ProviderTimeoutError):
        return "timeout"
    return "unavailable"


class FallbackProvider:
    def __init__(
        self,
        primary: Provider,
        secondary: Provider,
        *,
        on_fallback: Callable[[str, str, str], None] | None = None,
        primary_share: float = 0.4,
    ) -> None:
        self._primary, self._secondary = primary, secondary
        self._on_fallback = on_fallback
        self._share = primary_share
        # Express keys its cache on these: they name the provider that normally answers.
        self.name, self.model = primary.name, primary.model

    def _handed_over(self, err: Exception) -> None:
        reason = _reason(err)
        log.warning(
            '{"event": "provider_fallback", "from": "%s", "to": "%s", "reason": "%s"}',
            self._primary.name,
            self._secondary.name,
            reason,
        )
        if self._on_fallback:
            self._on_fallback(self._primary.name, self._secondary.name, reason)

    async def _run(self, call: str, timeout_ms: int, **kwargs: Any) -> Completion:
        started = time.monotonic()
        try:
            return await getattr(self._primary, call)(timeout_ms=max(int(timeout_ms * self._share), 1), **kwargs)
        except HANDS_OVER as err:
            self._handed_over(err)
        left = max(timeout_ms - int((time.monotonic() - started) * 1000), MIN_FALLBACK_MS)
        return await getattr(self._secondary, call)(timeout_ms=left, **kwargs)

    async def complete(
        self,
        *,
        request: LeadBriefRequest,
        system: str,
        messages: list[dict[str, str]],
        schema: dict[str, Any],
        timeout_ms: int,
    ) -> Completion:
        return await self._run("complete", timeout_ms, request=request, system=system, messages=messages, schema=schema)

    async def agent_step(
        self, *, request: Any, system: str, messages: list[dict[str, str]], timeout_ms: int
    ) -> Completion:
        return await self._run("agent_step", timeout_ms, request=request, system=system, messages=messages)

    async def stream_chat(self, *, system: str, messages: list[dict[str, str]], timeout_ms: int) -> AsyncIterator[str]:
        sent = False
        started = time.monotonic()
        try:
            async for piece in self._primary.stream_chat(  # type: ignore[attr-defined]
                system=system, messages=messages, timeout_ms=max(int(timeout_ms * self._share), 1)
            ):
                sent = True
                yield piece
            return
        except HANDS_OVER as err:
            if sent:  # half an answer was already shown: a second voice would make a mess of it
                raise
            self._handed_over(err)
        left = max(timeout_ms - int((time.monotonic() - started) * 1000), MIN_FALLBACK_MS)
        async for piece in self._secondary.stream_chat(  # type: ignore[attr-defined]
            system=system, messages=messages, timeout_ms=left
        ):
            yield piece
