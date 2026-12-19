"""Qdrant's API key (ADR 0031): production refuses to start without one, and the store sends it on every call."""

import asyncio
import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest
from pydantic import ValidationError

from app.config import Settings
from app.rag.store import Store

TOKEN = "test-internal-token-0123456789"


def make(**kw: object) -> Settings:
    return Settings(ai_internal_token=TOKEN, _env_file=None, **kw)  # type: ignore[call-arg]


def test_development_needs_no_key() -> None:
    assert make(qdrant_url="http://qdrant:6333").qdrant_api_key.get_secret_value() == ""
    assert make().app_env == "development"


def test_production_refuses_a_qdrant_url_without_a_key() -> None:
    with pytest.raises(ValidationError, match="QDRANT_API_KEY"):
        make(app_env="production", qdrant_url="http://qdrant:6333")


def test_production_refuses_the_in_process_store() -> None:
    # No URL means an in-memory store: every restart would silently forget the whole index.
    with pytest.raises(ValidationError, match="QDRANT_URL"):
        make(app_env="production", qdrant_api_key="k" * 32)


def test_production_with_a_url_and_a_key_is_accepted() -> None:
    s = make(app_env="production", qdrant_url="http://qdrant:6333", qdrant_api_key="k" * 32)
    assert s.qdrant_api_key.get_secret_value() == "k" * 32


def test_the_key_is_not_printed() -> None:
    s = make(app_env="production", qdrant_url="http://qdrant:6333", qdrant_api_key="k" * 32)
    assert "k" * 32 not in repr(s) and "k" * 32 not in str(s.model_dump())


class _Recorder(BaseHTTPRequestHandler):
    seen: list[dict[str, str]] = []

    def do_GET(self) -> None:  # noqa: N802  (the http.server hook name)
        type(self).seen.append({k.lower(): v for k, v in self.headers.items()})
        body = json.dumps({"result": {"exists": True}, "status": "ok", "time": 0}).encode()
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args: object) -> None:
        pass


def _serve() -> tuple[HTTPServer, str]:
    _Recorder.seen = []
    server = HTTPServer(("127.0.0.1", 0), _Recorder)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f"http://127.0.0.1:{server.server_port}"


def test_the_store_sends_the_key_on_every_call() -> None:
    server, url = _serve()
    try:

        async def go() -> None:
            store = Store(url, "fake", 8, api_key="s3cret-key-value")
            await store.ensure()
            await store.close()

        asyncio.run(go())
    finally:
        server.shutdown()
    assert _Recorder.seen, "the store made no request"
    assert all(h.get("api-key") == "s3cret-key-value" for h in _Recorder.seen)


def test_without_a_key_no_header_is_sent() -> None:
    server, url = _serve()
    try:

        async def go() -> None:
            store = Store(url, "fake", 8)
            await store.ensure()
            await store.close()

        asyncio.run(go())
    finally:
        server.shutdown()
    assert _Recorder.seen
    assert all("api-key" not in h for h in _Recorder.seen)
