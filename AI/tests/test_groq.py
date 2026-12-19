"""GroqProvider behind httpx.MockTransport: the request it builds, the errors it maps, and that the key never leaks."""

import asyncio
import json

import httpx
import pytest

from app.config import Settings
from app.providers import make_provider
from app.providers.base import (
    ProviderError,
    ProviderRateLimitedError,
    ProviderTimeoutError,
    ProviderUnavailableError,
)
from app.providers.bucket import TokenBucket
from app.providers.groq import GroqProvider

from .conftest import TOKEN
from .test_providers import MESSAGES, SCHEMA, request

KEY = "gsk_test_not_a_real_key_0123456789"


@pytest.fixture
def gsettings() -> Settings:
    return Settings(  # type: ignore[call-arg]
        ai_internal_token=TOKEN, ai_provider="groq", groq_api_key=KEY, _env_file=None
    )


def groq(settings: Settings, handler, bucket: TokenBucket | None = None) -> GroqProvider:
    return GroqProvider(settings, client=httpx.AsyncClient(transport=httpx.MockTransport(handler)), bucket=bucket)


def ok_body(text: str = '{"summary": "x"}') -> dict:
    return {
        "model": "openai/gpt-oss-20b",
        "choices": [{"message": {"content": text}}],
        "usage": {"prompt_tokens": 40, "completion_tokens": 12, "queue_time": 0.25, "prompt_time": 0.05},
    }


def complete(provider: GroqProvider):
    return asyncio.run(
        provider.complete(request=request(), system="sys", messages=MESSAGES, schema=SCHEMA, timeout_ms=30_000)
    )


def test_groq_is_chosen_by_config_and_needs_a_key() -> None:
    s = Settings(ai_internal_token=TOKEN, ai_provider="groq", groq_api_key=KEY, _env_file=None)  # type: ignore[call-arg]
    assert isinstance(make_provider(s), GroqProvider)
    with pytest.raises(ValueError, match="GROQ_API_KEY"):
        Settings(ai_internal_token=TOKEN, ai_provider="groq", _env_file=None)  # type: ignore[call-arg]


def test_complete_sends_the_schema_the_model_and_the_key_and_reads_the_answer(gsettings) -> None:
    seen: dict = {}

    def handler(req: httpx.Request) -> httpx.Response:
        seen["auth"] = req.headers["authorization"]
        seen["url"] = str(req.url)
        seen["body"] = json.loads(req.content)
        return httpx.Response(200, json=ok_body())

    out = complete(groq(gsettings, handler))
    assert seen["url"] == "https://api.groq.com/openai/v1/chat/completions"
    assert seen["auth"] == f"Bearer {KEY}"
    body = seen["body"]
    assert body["model"] == gsettings.groq_model
    assert body["temperature"] == 0
    assert body["messages"][0] == {"role": "system", "content": "sys"}
    assert body["response_format"]["type"] == "json_schema"
    assert body["response_format"]["json_schema"]["schema"] == SCHEMA
    assert out.text == '{"summary": "x"}'
    assert (out.input_tokens, out.output_tokens, out.model) == (40, 12, "openai/gpt-oss-20b")
    assert out.first_token_ms == 300  # queue + prompt time


def test_the_agent_step_uses_the_agent_model_and_the_plan_schema(gsettings) -> None:
    from app.agent.models import StepRequest  # noqa: PLC0415

    seen: dict = {}

    def handler(req: httpx.Request) -> httpx.Response:
        seen["body"] = json.loads(req.content)
        return httpx.Response(200, json=ok_body('{"type": "answer", "text": "hi"}'))

    step = StepRequest.model_validate({"orgId": "a" * 24, "question": "q"})
    asyncio.run(groq(gsettings, handler).agent_step(request=step, system="s", messages=MESSAGES, timeout_ms=30_000))
    assert seen["body"]["model"] == gsettings.groq_agent_model


def test_a_429_is_a_rate_limit_that_carries_retry_after(gsettings) -> None:
    def handler(req: httpx.Request) -> httpx.Response:
        return httpx.Response(429, headers={"retry-after": "7"}, json={"error": {"message": "slow down"}})

    with pytest.raises(ProviderRateLimitedError) as err:
        complete(groq(gsettings, handler))
    assert err.value.retry_after == 7.0


def test_a_429_without_retry_after_still_maps(gsettings) -> None:
    with pytest.raises(ProviderRateLimitedError) as err:
        complete(groq(gsettings, lambda req: httpx.Response(429, json={})))
    assert err.value.retry_after is None


def test_a_timeout_is_a_timeout(gsettings) -> None:
    def handler(req: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow", request=req)

    with pytest.raises(ProviderTimeoutError):
        complete(groq(gsettings, handler))


@pytest.mark.parametrize("status", [500, 502, 503])
def test_a_5xx_is_unavailable_so_a_fallback_may_take_over(gsettings, status) -> None:
    with pytest.raises(ProviderUnavailableError):
        complete(groq(gsettings, lambda req: httpx.Response(status, json={})))


def test_an_unreachable_host_is_unavailable(gsettings) -> None:
    def handler(req: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("refused", request=req)

    with pytest.raises(ProviderUnavailableError):
        complete(groq(gsettings, handler))


@pytest.mark.parametrize("status", [400, 401, 403, 404])
def test_a_4xx_is_a_plain_provider_error_not_unavailable(gsettings, status) -> None:
    with pytest.raises(ProviderError) as err:
        complete(groq(gsettings, lambda req: httpx.Response(status, json={"error": {"message": "nope"}})))
    assert not isinstance(err.value, ProviderUnavailableError)


def test_a_body_without_a_message_is_a_provider_error(gsettings) -> None:
    with pytest.raises(ProviderError, match="without a message"):
        complete(groq(gsettings, lambda req: httpx.Response(200, json={"choices": []})))


def test_no_error_message_ever_contains_the_key_or_the_request(gsettings) -> None:
    messages: list[str] = []
    for handler in (
        lambda req: httpx.Response(401, json={"error": {"message": f"bad key {KEY}"}}),
        lambda req: httpx.Response(500, text=f"echo {KEY}"),
        lambda req: httpx.Response(200, json={"choices": []}),
    ):
        with pytest.raises(ProviderError) as err:
            complete(groq(gsettings, handler))
        messages.append(str(err.value))
    assert all(KEY not in m and "the bundle" not in m for m in messages)
    assert KEY not in repr(gsettings)


def test_the_bucket_is_asked_first_and_a_dry_one_never_reaches_the_network(gsettings) -> None:
    calls: list[int] = []
    b = TokenBucket(1, 100)
    p = groq(gsettings, lambda req: (calls.append(1), httpx.Response(200, json=ok_body()))[1], bucket=b)
    complete(p)
    with pytest.raises(ProviderRateLimitedError):
        complete(p)
    assert calls == [1]


def sse(*pieces: str) -> bytes:
    lines = [f"data: {json.dumps({'choices': [{'delta': {'content': p}}]})}\n\n" for p in pieces]
    return ("".join(lines) + "data: [DONE]\n\n").encode()


async def collect(provider: GroqProvider) -> list[str]:
    return [p async for p in provider.stream_chat(system="s", messages=MESSAGES, timeout_ms=30_000)]


def test_stream_chat_yields_the_pieces_and_stops_at_done(gsettings) -> None:
    seen: dict = {}

    def handler(req: httpx.Request) -> httpx.Response:
        seen["body"] = json.loads(req.content)
        return httpx.Response(200, content=sse("Hel", "lo", ""), headers={"content-type": "text/event-stream"})

    assert asyncio.run(collect(groq(gsettings, handler))) == ["Hel", "lo"]
    assert seen["body"]["stream"] is True
    assert seen["body"]["model"] == gsettings.groq_model


def test_stream_chat_maps_errors_before_the_first_piece(gsettings) -> None:
    with pytest.raises(ProviderRateLimitedError):
        asyncio.run(collect(groq(gsettings, lambda req: httpx.Response(429, headers={"retry-after": "2"}))))
    with pytest.raises(ProviderUnavailableError):
        asyncio.run(collect(groq(gsettings, lambda req: httpx.Response(503))))
    with pytest.raises(ProviderError):
        asyncio.run(collect(groq(gsettings, lambda req: httpx.Response(401))))

    def timeout(req: httpx.Request) -> httpx.Response:
        raise httpx.ReadTimeout("slow", request=req)

    with pytest.raises(ProviderTimeoutError):
        asyncio.run(collect(groq(gsettings, timeout)))


def test_stream_chat_reports_an_unreadable_stream(gsettings) -> None:
    def handler(req: httpx.Request) -> httpx.Response:
        return httpx.Response(200, content=b"data: {not json\n\n")

    with pytest.raises(ProviderError, match="unreadable"):
        asyncio.run(collect(groq(gsettings, handler)))


@pytest.mark.parametrize("code", ["json_validate_failed", "tool_use_failed"])
def test_a_400_whose_json_failed_the_schema_hands_the_text_to_the_validator_instead_of_failing(gsettings, code) -> None:
    """Groq answers 400 `json_validate_failed` with the model's text when it could not meet the schema. That is a bad
    answer, not a bad request: the service's validator and its one retry deal with it, as for any provider."""

    def handler(req: httpx.Request) -> httpx.Response:
        error = {"code": code, "message": "x", "failed_generation": '{"answer": 3}'}
        return httpx.Response(400, json={"error": error})

    out = complete(groq(gsettings, handler))
    assert out.text == '{"answer": 3}'
    assert (out.input_tokens, out.output_tokens) == (0, 0)


def test_other_400s_stay_provider_errors(gsettings) -> None:
    with pytest.raises(ProviderError):
        complete(groq(gsettings, lambda req: httpx.Response(400, json={"error": {"code": "invalid_request_error"}})))
    with pytest.raises(ProviderError):
        complete(groq(gsettings, lambda req: httpx.Response(400, text="not json")))


def test_a_connection_that_died_while_idle_is_retried_once(gsettings) -> None:
    calls: list[int] = []

    def handler(req: httpx.Request) -> httpx.Response:
        calls.append(1)
        if len(calls) == 1:
            raise httpx.RemoteProtocolError("server disconnected", request=req)
        return httpx.Response(200, json=ok_body())

    assert complete(groq(gsettings, handler)).text == '{"summary": "x"}'
    assert len(calls) == 2


def test_a_second_dropped_connection_is_unavailable(gsettings) -> None:
    def handler(req: httpx.Request) -> httpx.Response:
        raise httpx.ReadError("reset", request=req)

    with pytest.raises(ProviderUnavailableError):
        complete(groq(gsettings, handler))
