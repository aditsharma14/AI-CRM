"""Telemetry of the AI service: the sanitizing exporter, a request's trace resumed from `traceparent`, nothing
sensitive in a span or a metric label (FastAPI and httpx instrumentation both on), and the RED, operation, refusal and
top-score metrics."""

from typing import Any, cast

import httpx
import pytest
from fastapi.testclient import TestClient
from opentelemetry.sdk.trace.export import SimpleSpanProcessor
from opentelemetry.sdk.trace.export.in_memory_span_exporter import InMemorySpanExporter

from app.config import Settings
from app.main import create_app
from app.telemetry import SanitizingExporter, clean_url, sanitize_attributes
from tests.conftest import AUTH, TOKEN

EMAIL = "victim.person@example.com"
PHONE = "15551234567"
SECRET = "Zorblax Quillfeather asked for a refund"
TRACE_ID = "0af7651916cd43dd8448eb211c80319c"
TRACEPARENT = f"00-{TRACE_ID}-b7ad6b7169203331-01"


def settings_with(**extra: object) -> Settings:
    return Settings(ai_internal_token=TOKEN, ai_provider="fake", _env_file=None, **extra)  # type: ignore[call-arg]


@pytest.fixture
def traced(monkeypatch: pytest.MonkeyPatch):
    """An app with tracing on; the OTLP exporter is replaced by an in-memory one, still behind the sanitizer."""
    inner = InMemorySpanExporter()
    import app.telemetry as telemetry

    original = telemetry.setup_tracing

    def setup(app, settings, exporter=None):  # type: ignore[no-untyped-def]
        provider = original(app, settings, exporter=inner)
        # Export each span as it ends, so the test needs no flush.
        provider.add_span_processor(SimpleSpanProcessor(SanitizingExporter(inner)))
        return provider

    monkeypatch.setattr("app.main.setup_tracing", setup)
    app = create_app(settings_with(otel_enabled=True))
    return TestClient(app), inner, app


def test_clean_url_and_attribute_allowlist() -> None:
    assert clean_url("http://u:p@h:6333/collections/x/points?q=a@b.co#f") == "http://h:6333/collections/x/points"
    assert clean_url("/v1/reset/abcdefghijklmnopqrstuvwxyz0123") == "/v1/reset/:redacted"
    out = sanitize_attributes(
        {"http.route": "/v1/chat", "db.statement": "x", "http.request.header.authorization": "t", "nimbus.k": "v"}
    )
    assert out == {"http.route": "/v1/chat", "nimbus.k": "v"}
    assert EMAIL not in str(sanitize_attributes({"http.url": f"http://x/y?e={EMAIL}", "nimbus.t": f"mail {EMAIL}"}))


def test_a_request_resumes_the_incoming_trace_and_chat_has_child_spans(traced) -> None:
    client, spans, _ = traced
    client.post(
        "/v1/index",
        headers=AUTH,
        json={"orgId": "org-a", "recordType": "note", "recordId": "n1", "version": 1, "title": "t", "text": "x " * 40},
    )
    spans.clear()
    res = client.post(
        "/v1/chat",
        headers={**AUTH, "traceparent": TRACEPARENT},
        json={"orgId": "org-a", "question": "what did the buyer say?"},
    )
    assert res.status_code == 200
    finished = spans.get_finished_spans()
    names = {s.name for s in finished}
    assert any("/v1/chat" in n for n in names), names
    assert "ai.retrieve" in names
    assert {format(s.context.trace_id, "032x") for s in finished} == {TRACE_ID}


def test_no_sensitive_data_in_spans_with_all_instrumentation_on(traced) -> None:
    client, spans, _ = traced
    client.post(
        f"/v1/index?email={EMAIL}&phone=%2B{PHONE}",
        headers={**AUTH, "cookie": "session=cookie-secret-value"},
        json={"orgId": "org-a", "recordType": "note", "recordId": "n1", "version": 1, "title": SECRET, "text": SECRET},
    )
    client.post("/v1/chat", headers=AUTH, json={"orgId": "org-a", "question": f"{SECRET} {EMAIL}"})
    # An outgoing call, the way Qdrant and Ollama are called (httpx), with a query string and a body.
    from opentelemetry.instrumentation.httpx import HTTPXClientInstrumentor

    http = httpx.Client(transport=httpx.MockTransport(lambda r: httpx.Response(200, json={})))
    HTTPXClientInstrumentor.instrument_client(http)
    http.post(f"http://qdrant:6333/collections/x/points/search?q={EMAIL}", json={"text": SECRET})
    finished = spans.get_finished_spans()
    assert len(finished) > 3
    dump = " ".join(
        f"{s.name} {dict(s.attributes or {})} {[(e.name, dict(e.attributes or {})) for e in s.events]} "
        f"{s.status.description}"
        for s in finished
    )
    for bad in (EMAIL, "victim.person", PHONE, "Zorblax", "cookie-secret-value", TOKEN):
        assert bad not in dump, bad
    for s in finished:
        for key in s.attributes or {}:
            assert key in {"http.method", "http.request.method", "http.status_code", "http.response.status_code",
                           "http.route", "http.url", "http.target", "http.scheme", "http.host", "http.flavor",
                           "url.full", "url.path", "url.scheme", "server.address", "server.port", "net.peer.name",
                           "net.peer.port", "network.protocol.version", "error.type", "exception.type",
                           "db.system", "db.operation", "db.name"} or key.startswith("nimbus."), key  # fmt: skip
        for key in ("http.url", "url.full", "http.target"):
            assert "?" not in str((s.attributes or {}).get(key, ""))


def test_tracing_is_off_by_default() -> None:
    client = TestClient(create_app(settings_with()))
    assert client.app.state.tracing is None  # type: ignore[attr-defined]


def test_metrics_red_operations_refusals_and_top_score() -> None:
    client = TestClient(create_app(settings_with()))
    client.post(
        "/v1/index",
        headers=AUTH,
        json={"orgId": "org-a", "recordType": "note", "recordId": "n1", "version": 1, "title": "T",
              "text": "Acme asked about onboarding next week."},
    )  # fmt: skip
    client.post("/v1/chat", headers=AUTH, json={"orgId": "org-a", "question": "Acme onboarding?"})
    client.post("/v1/chat", headers=AUTH, json={"orgId": "org-a", "question": f"zzz qqq {EMAIL}"})
    client.get("/nope/abcdefghijklmnopqrstuvwxyz")
    from prometheus_client import generate_latest

    text = generate_latest(client.app.state.ai_metrics.registry).decode()  # type: ignore[attr-defined]
    assert 'ai_http_requests_total{method="POST",route="/v1/chat",status="200"} 2.0' in text
    assert 'route="unmatched"' in text
    assert 'ai_operation_duration_seconds_count{operation="retrieve",outcome="ok"} 2.0' in text
    assert 'ai_operation_duration_seconds_count{operation="chat_stream",outcome="ok"} 2.0' in text
    assert 'ai_chat_answers_total{result="answered"} 1.0' in text
    assert 'ai_chat_answers_total{result="refused"} 1.0' in text
    assert "rag_retrieval_top_score_count 2.0" in text
    for bad in (EMAIL, "org-a", "Acme", "abcdefghijklmnopqrstuvwxyz"):
        assert bad not in text, bad


def test_provider_fallback_is_counted_on_the_prometheus_listener() -> None:
    """The count an alert reads: Groq refuses the connection, the fallback takes over, and the metric says so."""
    from prometheus_client import generate_latest

    settings = Settings.model_validate(
        {
            "ai_internal_token": TOKEN,
            "ai_provider": "groq",
            "groq_api_key": "placeholder-not-a-key",
            "groq_url": "http://127.0.0.1:9/v1",
            "ai_fallback_provider": "ollama",
            "ollama_url": "http://127.0.0.1:9",
        }
    )
    client = TestClient(create_app(settings))
    client.post(
        "/v1/index",
        headers=AUTH,
        json={"orgId": "org-a", "recordType": "note", "recordId": "n1", "version": 1, "title": "T",
              "text": "Acme asked about onboarding next week."},
    )  # fmt: skip
    client.post("/v1/chat", headers=AUTH, json={"orgId": "org-a", "question": "Acme onboarding?"})
    text = generate_latest(cast(Any, client.app).state.ai_metrics.registry).decode()
    assert 'provider_fallback_total{from_provider="groq",reason="unavailable",to_provider="ollama"}' in text


def test_the_module_level_app_is_built_once_so_the_listener_serves_its_metrics(monkeypatch: pytest.MonkeyPatch) -> None:
    """`uvicorn app.main:app` reads the attribute; a second read used to build a second app (and a second registry).

    The listener binds once per process, so it served the first app's registry while requests were counted on the
    second's: every metric on :9466 stayed at zero (found by the 2026-12-20 Groq drill).
    """
    import types

    import app.main as main

    built: list[Any] = []

    def fake_create_app() -> Any:
        fake = types.SimpleNamespace(state=types.SimpleNamespace(ai_metrics=object(), settings=object()))
        built.append(fake)
        return fake

    started: list[Any] = []
    monkeypatch.setattr(main, "create_app", fake_create_app)
    monkeypatch.setattr(main, "start_metrics_server", lambda metrics, settings: started.append(metrics))
    vars(main).pop("app", None)
    try:
        first = cast(Any, main).app
        second = cast(Any, main).app
    finally:
        vars(main).pop("app", None)
    assert first is second
    assert len(built) == 1
    assert started == [built[0].state.ai_metrics]
