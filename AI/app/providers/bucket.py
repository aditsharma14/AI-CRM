"""A token bucket for a provider's free-tier limits: requests per minute and tokens per minute.

Two buckets that refill continuously. `acquire(tokens)` takes one request and `tokens` tokens, waiting for the refill
when a bucket is short, and gives up (ProviderRateLimitedError) when the wait would pass the caller's time. The clock
and the sleep are injectable so tests (and the property test) run without real time."""

import asyncio
import time
from collections.abc import Awaitable, Callable

from app.providers.base import ProviderRateLimitedError


class TokenBucket:
    def __init__(
        self,
        rpm: int,
        tpm: int,
        *,
        clock: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ) -> None:
        if rpm < 1 or tpm < 1:
            raise ValueError("rpm and tpm must be at least 1")
        self._cap = {"requests": float(rpm), "tokens": float(tpm)}
        self._rate = {"requests": rpm / 60.0, "tokens": tpm / 60.0}
        self._level = dict(self._cap)
        self._clock, self._sleep = clock, sleep
        self._last = clock()
        self._lock = asyncio.Lock()

    def _refill(self) -> None:
        now = self._clock()
        gained = max(0.0, now - self._last)
        self._last = now
        for key in self._level:
            self._level[key] = min(self._cap[key], self._level[key] + gained * self._rate[key])

    def wait_needed(self, tokens: int) -> float:
        """Seconds until one request and `tokens` tokens are available (0 when now). Does not take anything."""
        self._refill()
        need_tokens = min(float(tokens), self._cap["tokens"])
        waits = [
            max(0.0, (1.0 - self._level["requests"]) / self._rate["requests"]),
            max(0.0, (need_tokens - self._level["tokens"]) / self._rate["tokens"]),
        ]
        return max(waits)

    async def acquire(self, tokens: int, *, max_wait_s: float) -> None:
        """Take one request and `tokens` tokens (a call bigger than a minute's allowance takes a whole minute's)."""
        async with self._lock:
            wait = self.wait_needed(tokens)
            if wait > max_wait_s:
                raise ProviderRateLimitedError(
                    "the provider's free-tier allowance is used up for now", retry_after=wait
                )
            if wait > 0:
                await self._sleep(wait)
                self._refill()
            self._level["requests"] -= 1.0
            self._level["tokens"] -= min(float(tokens), self._cap["tokens"])

    def level(self) -> tuple[float, float]:
        self._refill()
        return self._level["requests"], self._level["tokens"]
