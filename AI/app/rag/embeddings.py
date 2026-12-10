"""Embedders behind one interface: a deterministic hash embedder (tests, CI, the demo) and Ollama's nomic-embed-text."""

import hashlib
import math
from typing import Protocol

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


def make_embedder(settings: Settings) -> Embedder:
    return OllamaEmbedder(settings) if settings.ai_embedder == "ollama" else HashEmbedder()
