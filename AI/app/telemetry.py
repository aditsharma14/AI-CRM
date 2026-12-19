"""Traces and Prometheus metrics for the AI service.

Traces: OpenTelemetry, off unless OTEL_ENABLED=true. FastAPI and httpx (so every Qdrant and Ollama call is a child span)
are instrumented, an incoming `traceparent` is resumed (the worker's job span is the parent), and spans leave through an
exporter wrapper that keeps only allowlisted attributes: a span is read-only once ended, so the rule is enforced on the
way out (the collector repeats it). Metrics: prometheus_client on a port of its own, never the API port. Every label
is a closed set; no prompt, answer, record text, org or user id is ever a label or an attribute."""

import logging
import re
import time
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from typing import Any

from opentelemetry.sdk.trace import ReadableSpan
from opentelemetry.sdk.trace.export import SpanExporter, SpanExportResult
from prometheus_client import CollectorRegistry, Counter, Histogram, start_http_server

from app.config import Settings

log = logging.getLogger("app.telemetry")

ALLOWED_KEYS = {
    "http.method", "http.request.method", "http.status_code", "http.response.status_code", "http.route", "http.url",
    "http.target", "http.scheme", "http.host", "http.flavor", "url.full", "url.path", "url.scheme", "server.address",
    "server.port", "net.peer.name", "net.peer.port", "network.protocol.version", "error.type", "exception.type",
    "db.system", "db.operation", "db.name",
}  # fmt: skip
OWN_PREFIX = "nimbus."
URL_KEYS = {"http.url", "http.target", "url.full", "url.path"}
EMAIL = re.compile(r"[^\s@/?=&]+@[^\s@/?=&]+\.[A-Za-z]{2,}")
PHONE = re.compile(r"\+?\d[\d\s().-]{8,}\d")
LONG_SEGMENT = re.compile(r"^[A-Za-z0-9_.~%-]{20,}$")


def clean_url(raw: str) -> str:
    """No query string, fragment or credentials, and token-or-id-looking path segments replaced."""
    no_query = re.split(r"[?#]", raw, maxsplit=1)[0]
    m = re.match(r"^([a-z][a-z0-9+.-]*://)(?:[^/@]*@)?(.*)$", no_query, re.IGNORECASE)
    prefix, rest = (m.group(1), m.group(2)) if m else ("", no_query)
    return prefix + "/".join(":redacted" if LONG_SEGMENT.match(seg) else seg for seg in rest.split("/"))


def scrub(value: str) -> str:
    return PHONE.sub("[redacted]", EMAIL.sub("[redacted]", value))


def sanitize_attributes(attrs: Any) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for key, value in (attrs or {}).items():
        if key not in ALLOWED_KEYS and not key.startswith(OWN_PREFIX):
            continue
        out[key] = scrub(clean_url(value) if key in URL_KEYS else value) if isinstance(value, str) else value
    return out


def sanitize_span(span: ReadableSpan) -> ReadableSpan:
    """A copy with allowed attributes only, events reduced to name and exception type, no link attributes and no
    status message (an exception message or a URL could hold a query or a record's text)."""
    from opentelemetry.sdk.trace import Event
    from opentelemetry.trace import Link, Status

    events = [
        Event(
            scrub(e.name),
            sanitize_attributes({k: v for k, v in (e.attributes or {}).items() if k == "exception.type"}),
            e.timestamp,
        )
        for e in span.events
    ]
    links = [Link(link.context) for link in span.links]
    return ReadableSpan(
        name=scrub(" ".join(clean_url(p) if p.startswith("/") else p for p in span.name.split(" "))),
        context=span.context,
        parent=span.parent,
        resource=span.resource,
        attributes=sanitize_attributes(span.attributes),
        events=events,
        links=links,
        kind=span.kind,
        status=Status(span.status.status_code),
        start_time=span.start_time,
        end_time=span.end_time,
        instrumentation_scope=span.instrumentation_scope,
    )


class SanitizingExporter(SpanExporter):
    def __init__(self, inner: SpanExporter) -> None:
        self._inner = inner

    def export(self, spans: Sequence[ReadableSpan]) -> SpanExportResult:
        return self._inner.export([sanitize_span(s) for s in spans])

    def shutdown(self) -> None:
        self._inner.shutdown()

    def force_flush(self, timeout_millis: int = 30000) -> bool:
        return self._inner.force_flush(timeout_millis)


def setup_tracing(app: Any, settings: Settings, exporter: SpanExporter | None = None) -> Any:
    """Starts tracing for this app when enabled; returns the provider (tests flush it) or None."""
    if not settings.otel_enabled:
        return None
    from opentelemetry.exporter.otlp.proto.http.trace_exporter import OTLPSpanExporter
    from opentelemetry.instrumentation.fastapi import FastAPIInstrumentor
    from opentelemetry.instrumentation.httpx import HTTPXClientInstrumentor
    from opentelemetry.sdk.resources import Resource
    from opentelemetry.sdk.trace import TracerProvider
    from opentelemetry.sdk.trace.export import BatchSpanProcessor
    from opentelemetry.sdk.trace.sampling import ParentBased, TraceIdRatioBased

    inner = exporter or OTLPSpanExporter(endpoint=f"{settings.otel_exporter_otlp_endpoint.rstrip('/')}/v1/traces")
    provider = TracerProvider(
        resource=Resource.create({"service.name": "nimbus-ai"}),
        sampler=ParentBased(TraceIdRatioBased(settings.otel_traces_sampler_arg)),
    )
    provider.add_span_processor(BatchSpanProcessor(SanitizingExporter(inner)))
    FastAPIInstrumentor.instrument_app(app, tracer_provider=provider, excluded_urls="health")
    HTTPXClientInstrumentor().instrument(tracer_provider=provider)
    return provider


class AiMetrics:
    """The service's Prometheus metrics, in a registry of their own (so a test app has its own counts)."""

    def __init__(self) -> None:
        self.registry = CollectorRegistry()
        buckets = (0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, 60, 120)
        self.requests = Counter(
            "ai_http_requests_total", "Requests by method, route template and status.",
            ["method", "route", "status"], registry=self.registry,
        )  # fmt: skip
        self.request_seconds = Histogram(
            "ai_http_request_duration_seconds", "Request duration by method, route template and status.",
            ["method", "route", "status"], buckets=buckets, registry=self.registry,
        )  # fmt: skip
        self.operation_seconds = Histogram(
            "ai_operation_duration_seconds", "AI work by operation and outcome.",
            ["operation", "outcome"], buckets=buckets, registry=self.registry,
        )  # fmt: skip
        self.top_score = Histogram(
            "rag_retrieval_top_score", "Best rerank score of each chat retrieval (0 when nothing was found).",
            buckets=(0, 0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1), registry=self.registry,
        )  # fmt: skip
        self.provider_fallbacks = Counter(
            "provider_fallback_total", "Times the fallback took over, by provider pair and reason (never content).",
            ["from_provider", "to_provider", "reason"], registry=self.registry,
        )  # fmt: skip
        self.chat_answers = Counter(
            "ai_chat_answers_total", "Chat answers: answered, or refused (the assistant said it does not know).",
            ["result"], registry=self.registry,
        )  # fmt: skip

    @contextmanager
    def operation(self, name: str) -> Iterator[None]:
        """Times a block; an exception is outcome=error and still propagates."""
        started = time.perf_counter()
        outcome = "ok"
        try:
            yield
        except BaseException:
            outcome = "error"
            raise
        finally:
            self.operation_seconds.labels(name, outcome).observe(time.perf_counter() - started)


_servers: set[int] = set()


def start_metrics_server(metrics: AiMetrics, settings: Settings) -> None:
    """Serves /metrics on its own port (once per process); 0 starts nothing."""
    port = settings.ai_metrics_port
    if not port or port in _servers:
        return
    _servers.add(port)
    start_http_server(port, addr=settings.ai_metrics_host, registry=metrics.registry)
    log.info("metrics listening on %s:%s", settings.ai_metrics_host, port)
