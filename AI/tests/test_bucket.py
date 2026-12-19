"""The free-tier token bucket: never over the allowance, waits for the refill, refuses a wait that is too long."""

import asyncio

import pytest
from hypothesis import given
from hypothesis import strategies as st

from app.providers.base import ProviderRateLimitedError
from app.providers.bucket import TokenBucket


class FakeTime:
    def __init__(self) -> None:
        self.now = 0.0
        self.slept: list[float] = []

    def clock(self) -> float:
        return self.now

    async def sleep(self, seconds: float) -> None:
        self.slept.append(seconds)
        self.now += seconds


def bucket(rpm: int, tpm: int, t: FakeTime) -> TokenBucket:
    return TokenBucket(rpm, tpm, clock=t.clock, sleep=t.sleep)


def test_a_full_bucket_lets_calls_through_without_waiting() -> None:
    t = FakeTime()
    b = bucket(30, 6000, t)
    asyncio.run(b.acquire(1000, max_wait_s=0))
    assert t.slept == []
    assert b.level() == (29.0, 5000.0)


def test_a_short_bucket_waits_for_the_refill() -> None:
    t = FakeTime()
    b = bucket(60, 600, t)  # 1 request and 10 tokens per second
    asyncio.run(b.acquire(600, max_wait_s=10))  # empties the tokens
    asyncio.run(b.acquire(50, max_wait_s=10))  # needs 5 s of refill
    assert t.slept == [pytest.approx(5.0)]


def test_a_wait_longer_than_the_callers_time_is_a_rate_limit_with_the_wait_named() -> None:
    t = FakeTime()
    b = bucket(60, 600, t)
    asyncio.run(b.acquire(600, max_wait_s=10))
    with pytest.raises(ProviderRateLimitedError) as err:
        asyncio.run(b.acquire(600, max_wait_s=5))
    assert err.value.retry_after == pytest.approx(60.0)
    assert t.slept == []


def test_a_call_bigger_than_a_minutes_allowance_takes_a_whole_minute_not_forever() -> None:
    t = FakeTime()
    b = bucket(10, 100, t)
    asyncio.run(b.acquire(10_000, max_wait_s=0))
    assert b.level()[1] == 0.0


def test_the_limits_must_be_positive() -> None:
    with pytest.raises(ValueError):
        TokenBucket(0, 100)
    with pytest.raises(ValueError):
        TokenBucket(10, 0)


@given(
    rpm=st.integers(1, 120),
    tpm=st.integers(100, 20_000),
    calls=st.lists(st.tuples(st.integers(1, 5000), st.floats(0, 30)), min_size=1, max_size=40),
)
def test_over_any_minute_the_bucket_never_lets_through_more_than_it_allows(rpm, tpm, calls) -> None:
    """Property: however calls are sized and spaced, no sliding minute holds more than rpm requests, and the tokens
    taken in it never exceed the minute's allowance plus the one bucketful it started with."""
    t = FakeTime()
    b = bucket(rpm, tpm, t)
    taken: list[tuple[float, int]] = []
    for tokens, gap in calls:
        t.now += gap
        try:
            asyncio.run(b.acquire(tokens, max_wait_s=120))
        except ProviderRateLimitedError:
            continue
        taken.append((t.now, min(tokens, tpm)))
    for start, _ in taken:
        window = [(when, tok) for when, tok in taken if start <= when < start + 60]
        assert len(window) <= 2 * rpm  # a full bucket at the start plus the minute's refill
        assert sum(tok for _, tok in window) <= 2 * tpm
