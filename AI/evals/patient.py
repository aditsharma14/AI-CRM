"""Eval only: waits out a free tier's rate limit (the provider's retry-after) instead of failing the case, so a run of
many cases on a limited key still measures the model and not the limiter. The service never does this."""

import asyncio
from typing import Any

from app.providers.base import ProviderRateLimitedError

MAX_WAIT_S = 90.0
TRIES = 6


class PatientProvider:
    def __init__(self, inner: Any) -> None:
        self.inner, self.name = inner, inner.name

    @property
    def model(self) -> str:
        return self.inner.model

    async def _patiently(self, call: str, **kwargs: Any) -> Any:
        for attempt in range(TRIES):
            try:
                return await getattr(self.inner, call)(**kwargs)
            except ProviderRateLimitedError as err:
                if attempt == TRIES - 1:
                    raise
                await asyncio.sleep(min(MAX_WAIT_S, (err.retry_after or 0) + 2.0 + 5.0 * attempt))

    async def complete(self, **kwargs: Any) -> Any:
        return await self._patiently("complete", **kwargs)

    async def agent_step(self, **kwargs: Any) -> Any:
        return await self._patiently("agent_step", **kwargs)
