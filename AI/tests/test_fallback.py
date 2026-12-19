"""The fallback: when it takes over, when it must not, what it reports, and what the service shows."""

import asyncio
from typing import Any

import pytest

from app.config import Settings
from app.lead_brief.models import LeadBriefRequest
from app.main import create_app
from app.providers import make_provider
from app.providers.base import (
    Completion,
    ProviderError,
    ProviderRateLimitedError,
    ProviderTimeoutError,
    ProviderUnavailableError,
)
from app.providers.fake import FakeProvider
from app.providers.fallback import FallbackProvider
from app.providers.groq import GroqProvider
from app.providers.ollama import OllamaProvider

from .conftest import TOKEN
from .test_providers import MESSAGES, SCHEMA, request

# A placeholder that is not shaped like a key (the secret scanner reads the variable name next to a literal).
FAKE_KEY = "placeholder-not-a-key"


class Stub:
    """A provider that raises `error` (when set) or answers with its name; records the time limit it was given."""

    def __init__(self, name: str, error: Exception | None = None, pieces: list[str] | None = None) -> None:
        self.name, self.model = name, f"{name}-model"
        self.error, self.pieces = error, ["a", "b"] if pieces is None else pieces
        self.limits: list[int] = []

    async def complete(self, *, request: LeadBriefRequest, system: str, messages: Any, schema: Any, timeout_ms: int):
        self.limits.append(timeout_ms)
        if self.error:
            raise self.error
        return Completion(text=self.name, input_tokens=1, output_tokens=1, model=self.model)

    async def agent_step(self, *, request: Any, system: str, messages: Any, timeout_ms: int):
        return await self.complete(request=request, system=system, messages=messages, schema={}, timeout_ms=timeout_ms)

    async def stream_chat(self, *, system: str, messages: Any, timeout_ms: int):
        self.limits.append(timeout_ms)
        if self.error and not self.pieces:
            raise self.error
        for i, piece in enumerate(self.pieces):
            if self.error and i == len(self.pieces) - 1:
                raise self.error  # after the earlier pieces went out
            yield piece


def run_complete(p: FallbackProvider) -> Completion:
    return asyncio.run(p.complete(request=request(), system="s", messages=MESSAGES, schema=SCHEMA, timeout_ms=60_000))


async def collect(p: FallbackProvider) -> list[str]:
    return [x async for x in p.stream_chat(system="s", messages=MESSAGES, timeout_ms=60_000)]


@pytest.mark.parametrize(
    ("error", "reason"),
    [
        (ProviderRateLimitedError("busy"), "rate_limited"),
        (ProviderTimeoutError("slow"), "timeout"),
        (ProviderUnavailableError("down"), "unavailable"),
    ],
)
def test_the_second_provider_answers_when_the_first_is_limited_slow_or_down(error, reason) -> None:
    seen: list[tuple[str, str, str]] = []
    p = FallbackProvider(Stub("groq", error), Stub("ollama"), on_fallback=lambda *a: seen.append(a))
    assert run_complete(p).text == "ollama"
    assert seen == [("groq", "ollama", reason)]


def test_a_healthy_first_provider_answers_and_nothing_is_reported() -> None:
    seen: list = []
    p = FallbackProvider(Stub("groq"), Stub("ollama"), on_fallback=lambda *a: seen.append(a))
    assert run_complete(p).text == "groq"
    assert seen == []


def test_a_plain_provider_error_is_not_hidden_behind_the_fallback() -> None:
    second = Stub("ollama")
    p = FallbackProvider(Stub("groq", ProviderError("Groq returned 401")), second)
    with pytest.raises(ProviderError):
        run_complete(p)
    assert second.limits == []


def test_when_both_fail_the_second_ones_error_is_the_one_raised() -> None:
    p = FallbackProvider(Stub("groq", ProviderRateLimitedError("busy")), Stub("ollama", ProviderTimeoutError("slow")))
    with pytest.raises(ProviderTimeoutError):
        run_complete(p)


def test_the_first_gets_only_its_share_of_the_time_so_the_second_has_some_left() -> None:
    first, second = Stub("groq", ProviderTimeoutError("slow")), Stub("ollama")
    run_complete(FallbackProvider(first, second, primary_share=0.4))
    assert first.limits == [24_000]
    assert 50_000 < second.limits[0] <= 60_000


def test_the_agent_step_falls_back_too() -> None:
    p = FallbackProvider(Stub("groq", ProviderUnavailableError("down")), Stub("ollama"))
    out = asyncio.run(p.agent_step(request=None, system="s", messages=MESSAGES, timeout_ms=60_000))
    assert out.text == "ollama"


def test_it_reports_the_main_providers_name_and_model_for_the_cache_key() -> None:
    p = FallbackProvider(Stub("groq"), Stub("ollama"))
    assert (p.name, p.model) == ("groq", "groq-model")


def test_a_stream_that_fails_before_any_text_continues_on_the_second() -> None:
    seen: list = []
    p = FallbackProvider(
        Stub("groq", ProviderRateLimitedError("busy"), pieces=[]),
        Stub("ollama", pieces=["o", "k"]),
        on_fallback=lambda *a: seen.append(a),
    )
    assert asyncio.run(collect(p)) == ["o", "k"]
    assert seen == [("groq", "ollama", "rate_limited")]


def test_a_stream_that_fails_midway_is_not_restarted_on_the_second() -> None:
    second = Stub("ollama")
    p = FallbackProvider(Stub("groq", ProviderUnavailableError("down"), pieces=["a", "b"]), second)
    with pytest.raises(ProviderUnavailableError):
        asyncio.run(collect(p))
    assert second.limits == []


def test_a_healthy_stream_passes_through() -> None:
    assert asyncio.run(collect(FallbackProvider(Stub("groq", pieces=["h", "i"]), Stub("ollama")))) == ["h", "i"]


# ---- configuration


def settings(**kw: Any) -> Settings:
    return Settings(ai_internal_token=TOKEN, _env_file=None, **kw)  # type: ignore[call-arg]


def test_make_provider_wraps_groq_with_ollama_when_asked() -> None:
    p = make_provider(settings(ai_provider="groq", groq_api_key=FAKE_KEY, ai_fallback_provider="ollama"))
    assert isinstance(p, FallbackProvider)
    assert isinstance(p._primary, GroqProvider) and isinstance(p._secondary, OllamaProvider)


def test_no_fallback_by_default_and_never_the_same_provider_twice() -> None:
    assert isinstance(make_provider(settings()), FakeProvider)
    same = make_provider(settings(ai_provider="ollama", ai_fallback_provider="ollama"))
    assert isinstance(same, OllamaProvider)


def test_the_fake_provider_cannot_be_the_fallback() -> None:
    with pytest.raises(ValueError):
        settings(ai_fallback_provider="fake")


def test_the_service_counts_each_fallback_as_a_metric() -> None:
    from fastapi.testclient import TestClient  # noqa: PLC0415

    app = create_app(settings(ai_provider="groq", groq_api_key=FAKE_KEY, ai_fallback_provider="ollama"))
    provider = app.state.provider
    provider._primary = Stub("groq", ProviderRateLimitedError("busy"))
    provider._secondary = Stub("ollama")
    run_complete(provider)
    assert app.state.metrics.value("provider_fallback_total", frm="groq", to="ollama", reason="rate_limited") == 1
    text = TestClient(app).get("/metrics", headers={"X-Internal-Token": TOKEN}).text
    assert 'provider_fallback_total{frm="groq",reason="rate_limited",to="ollama"} 1' in text
