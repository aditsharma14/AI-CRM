"""The remaining model clients without a network: Ollama's stream and embedder, the sentence-transformers reranker (a
stub module), the empty cases of the rerankers, and Groq's stream when the host cannot be reached."""

import asyncio
import json
import sys
import types

import httpx
import pytest

from app.config import Settings
from app.providers.base import ProviderError, ProviderRateLimitedError, ProviderTimeoutError, ProviderUnavailableError
from app.providers.groq import GroqProvider
from app.providers.ollama import OllamaProvider
from app.rag import embeddings as emb
from app.rag.embeddings import EmbedError, OllamaEmbedder
from app.rag.rerank import CrossEncoderReranker, HfCrossEncoderReranker, LexicalReranker
from app.rag.store import Hit

from .conftest import TOKEN

# A placeholder that is not shaped like a key (the secret scanner reads the variable name next to a literal).
FAKE_KEY = "placeholder-not-a-key"

S = Settings(ai_internal_token=TOKEN, _env_file=None)  # type: ignore[call-arg]
MESSAGES = [{"role": "user", "content": "q"}]


def hit(text: str) -> Hit:
    return Hit(record_type="note", record_id="1", chunk_idx=0, title="t", text=text, fused_rank=1)


def ollama(handler) -> OllamaProvider:
    return OllamaProvider(S, client=httpx.AsyncClient(transport=httpx.MockTransport(handler)))


async def collect(p) -> list[str]:
    return [x async for x in p.stream_chat(system="s", messages=MESSAGES, timeout_ms=5000)]


def ndjson(*pieces: str) -> bytes:
    return ("\n".join(json.dumps({"message": {"content": p}}) for p in pieces) + "\n\n").encode()


def test_ollama_streams_pieces_and_skips_blank_lines() -> None:
    assert asyncio.run(collect(ollama(lambda r: httpx.Response(200, content=ndjson("a", "", "b"))))) == ["a", "b"]


def test_ollama_stream_errors_are_typed() -> None:
    with pytest.raises(ProviderRateLimitedError):
        asyncio.run(collect(ollama(lambda r: httpx.Response(429))))
    with pytest.raises(ProviderError):
        asyncio.run(collect(ollama(lambda r: httpx.Response(500))))
    with pytest.raises(ProviderError, match="unreadable"):
        asyncio.run(collect(ollama(lambda r: httpx.Response(200, content=b"{nope\n"))))

    def slow(req):
        raise httpx.ReadTimeout("slow", request=req)

    def down(req):
        raise httpx.ConnectError("refused", request=req)

    with pytest.raises(ProviderTimeoutError):
        asyncio.run(collect(ollama(slow)))
    with pytest.raises(ProviderError, match="could not reach"):
        asyncio.run(collect(ollama(down)))


def test_ollama_stream_sends_think_when_configured() -> None:
    seen: dict = {}

    def handler(req):
        seen.update(json.loads(req.content))
        return httpx.Response(200, content=ndjson("x"))

    s = S.model_copy(update={"ollama_think": False})
    p = OllamaProvider(s, client=httpx.AsyncClient(transport=httpx.MockTransport(handler)))
    asyncio.run(collect(p))
    assert seen["think"] is False and seen["stream"] is True


def test_groq_stream_reports_an_unreachable_host_as_unavailable() -> None:
    def down(req):
        raise httpx.ConnectError("refused", request=req)

    s = Settings(ai_internal_token=TOKEN, groq_api_key=FAKE_KEY, _env_file=None)  # type: ignore[call-arg]
    p = GroqProvider(s, client=httpx.AsyncClient(transport=httpx.MockTransport(down)))
    with pytest.raises(ProviderUnavailableError):
        asyncio.run(collect(p))


# ---- Ollama's embedder


class FakeClient:
    """Stands in for httpx.AsyncClient inside OllamaEmbedder.embed."""

    response: httpx.Response | Exception

    def __init__(self, **kwargs) -> None:
        pass

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc) -> None:
        return None

    async def post(self, url, json):  # noqa: A002
        if isinstance(self.response, Exception):
            raise self.response
        self.response.request = httpx.Request("POST", url)
        return self.response


def embed(monkeypatch, response, texts=("a",)):
    FakeClient.response = response
    monkeypatch.setattr(emb.httpx, "AsyncClient", FakeClient)
    return asyncio.run(OllamaEmbedder(S).embed(list(texts)))


def test_the_ollama_embedder_returns_the_vectors(monkeypatch) -> None:
    out = embed(monkeypatch, httpx.Response(200, json={"embeddings": [[0.1] * 768]}))
    assert len(out) == 1 and len(out[0]) == 768


@pytest.mark.parametrize(
    "response",
    [
        httpx.Response(500, json={}),
        httpx.Response(200, json={"nope": 1}),
        httpx.Response(200, json={"embeddings": [[0.1] * 5]}),
        httpx.ConnectError("refused"),
    ],
)
def test_the_ollama_embedder_fails_cleanly(monkeypatch, response) -> None:
    with pytest.raises(EmbedError):
        embed(monkeypatch, response)


# ---- rerankers


def test_lexical_reranker_scores_zero_for_a_query_with_no_content_words() -> None:
    assert asyncio.run(LexicalReranker().score("the of a", [hit("anything")])) == [0.0]


def test_the_hf_reranker_with_no_hits_loads_nothing() -> None:
    def never():
        raise AssertionError("the model must not load for no hits")

    assert asyncio.run(HfCrossEncoderReranker("m", model_factory=never).score("q", [])) == []


def test_the_sentence_transformers_reranker_squashes_scores(monkeypatch) -> None:
    class Model:
        def __init__(self, name):
            self.name = name

        def predict(self, pairs):
            return [0.0 for _ in pairs]

    module = types.ModuleType("sentence_transformers")
    module.CrossEncoder = Model  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "sentence_transformers", module)
    assert asyncio.run(CrossEncoderReranker("m").score("q", [hit("x")])) == [0.5]


def test_the_sentence_transformers_reranker_says_how_to_install_it(monkeypatch) -> None:
    monkeypatch.setitem(sys.modules, "sentence_transformers", None)
    with pytest.raises(RuntimeError, match="sentence-transformers"):
        CrossEncoderReranker("m")
