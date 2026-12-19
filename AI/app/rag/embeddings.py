"""Embedders behind one interface: a deterministic hash embedder (tests, CI, the demo) and Ollama's nomic-embed-text."""

import asyncio
import hashlib
import math
import re
from collections.abc import Callable
from typing import Any, Protocol

import httpx

from app.config import Settings
from app.rag.text import tokens


class EmbedError(Exception):
    """The embedder failed (unreachable, model missing). Messages never carry text that was being embedded."""


class Embedder(Protocol):
    id: str
    dim: int

    async def embed(self, texts: list[str]) -> list[list[float]]: ...


class HashEmbedder:
    """Signed bag-of-words hashing into `dim` buckets, L2-normalised. Same text, same vector, on every machine."""

    id = "fake-hash"

    def __init__(self, dim: int = 256) -> None:
        self.dim = dim

    def _one(self, text: str) -> list[float]:
        vec = [0.0] * self.dim
        for tok in tokens(text):
            digest = hashlib.blake2b(tok.encode(), digest_size=8).digest()
            vec[int.from_bytes(digest[:4], "big") % self.dim] += 1.0 if digest[4] & 1 else -1.0
        norm = math.sqrt(sum(v * v for v in vec)) or 1.0
        return [v / norm for v in vec]

    async def embed(self, texts: list[str]) -> list[list[float]]:
        return [self._one(t) for t in texts]


class OllamaEmbedder:
    id = "ollama-nomic-embed-text"
    dim = 768

    def __init__(self, settings: Settings) -> None:
        self._url = settings.ollama_url.rstrip("/")
        self._model = settings.ollama_embed_model
        self._timeout = settings.ai_timeout_ms / 1000

    async def embed(self, texts: list[str]) -> list[list[float]]:
        try:
            async with httpx.AsyncClient(timeout=self._timeout) as http:
                res = await http.post(f"{self._url}/api/embed", json={"model": self._model, "input": texts})
            res.raise_for_status()
            vectors = res.json()["embeddings"]
        except (httpx.HTTPError, KeyError, ValueError) as err:
            raise EmbedError("the embedding model is unavailable") from err
        if len(vectors) != len(texts) or any(len(v) != self.dim for v in vectors):
            raise EmbedError("the embedding model returned an unexpected shape")
        return vectors


class HfEmbedder:
    """A local ONNX model through fastembed (BAAI/bge-small-en-v1.5: 384 dimensions, about 130 MB). The model loads on
    first use, in a worker thread, so the service starts at once and a missing model fails a request, not the boot."""

    def __init__(self, model: str, dim: int, model_factory: Callable[[], Any] | None = None) -> None:
        self.id = "hf-" + re.sub(r"[^a-z0-9]+", "-", model.lower()).strip("-")
        self.dim = dim
        self._model_name = model
        self._factory = model_factory or self._load
        self._model: Any = None

    def _load(self) -> Any:
        from fastembed import TextEmbedding  # noqa: PLC0415  (heavy import: only when this embedder is chosen)

        return TextEmbedding(model_name=self._model_name)

    def _run(self, texts: list[str]) -> list[list[float]]:
        if self._model is None:
            self._model = self._factory()
        return [[float(x) for x in v] for v in self._model.embed(texts)]

    async def embed(self, texts: list[str]) -> list[list[float]]:
        try:
            vectors = await asyncio.to_thread(self._run, texts)
        except Exception as err:  # noqa: BLE001  (any model or runtime failure; the message never carries the text)
            raise EmbedError("the embedding model is unavailable") from err
        if len(vectors) != len(texts) or any(len(v) != self.dim for v in vectors):
            raise EmbedError("the embedding model returned an unexpected shape")
        return vectors


def make_embedder(settings: Settings) -> Embedder:
    if settings.ai_embedder == "ollama":
        return OllamaEmbedder(settings)
    if settings.ai_embedder == "hf":
        return HfEmbedder(settings.hf_embed_model, settings.hf_embed_dim)
    return HashEmbedder()
