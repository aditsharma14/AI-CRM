"""Rerankers: score each candidate chunk against the query in [0, 1]. The lexical one is the built-in (CI, demo); the
cross-encoder is a small local model, installed by hand (`pip install sentence-transformers`) and never required."""

import asyncio
import math
from collections.abc import Callable
from typing import Any, Protocol

from app.config import Settings
from app.rag.store import Hit
from app.rag.text import tokens


class Reranker(Protocol):
    name: str

    async def score(self, query: str, hits: list[Hit]) -> list[float]: ...


class LexicalReranker:
    """Share of the query's content words found in the chunk (title included), plus a bonus for adjacent pairs."""

    name = "lexical"

    async def score(self, query: str, hits: list[Hit]) -> list[float]:
        want = tokens(query)
        if not want:
            return [0.0] * len(hits)
        pairs = {(a, b) for a, b in zip(want, want[1:], strict=False)}
        out = []
        for hit in hits:
            have = tokens(f"{hit.title} {hit.text}")
            bag = set(have)
            coverage = sum(1 for t in set(want) if t in bag) / len(set(want))
            seen = {(a, b) for a, b in zip(have, have[1:], strict=False)}
            phrase = (len(pairs & seen) / len(pairs)) if pairs else 0.0
            out.append(min(1.0, 0.85 * coverage + 0.15 * phrase))
        return out


class CrossEncoderReranker:
    name = "cross-encoder"

    def __init__(self, model: str) -> None:
        try:
            from sentence_transformers import CrossEncoder  # noqa: PLC0415  (optional dependency)
        except ImportError as err:
            raise RuntimeError("RAG_RERANKER=cross-encoder needs: pip install sentence-transformers") from err
        self._model = CrossEncoder(model)

    async def score(self, query: str, hits: list[Hit]) -> list[float]:
        import math  # noqa: PLC0415

        raw = await asyncio.to_thread(self._model.predict, [(query, f"{h.title}\n{h.text}") for h in hits])
        return [1 / (1 + math.exp(-float(r))) for r in raw]


class HfCrossEncoderReranker:
    """A small cross-encoder run by fastembed's ONNX runtime (no torch). Raw logits become 0..1 with a sigmoid, the
    scale the lexical one and `rag_min_score` use. Loads on first use, in a worker thread."""

    name = "hf-cross-encoder"

    def __init__(self, model: str, model_factory: Callable[[], Any] | None = None) -> None:
        self._model_name = model
        self._factory = model_factory or self._load
        self._model: Any = None

    def _load(self) -> Any:
        from fastembed.rerank.cross_encoder import TextCrossEncoder  # noqa: PLC0415

        return TextCrossEncoder(model_name=self._model_name)

    def _run(self, query: str, hits: list[Hit]) -> list[float]:
        if self._model is None:
            self._model = self._factory()
        raw = self._model.rerank_pairs([(query, f"{h.title}\n{h.text}") for h in hits])
        return [1 / (1 + math.exp(-max(-60.0, min(60.0, float(r))))) for r in raw]

    async def score(self, query: str, hits: list[Hit]) -> list[float]:
        if not hits:
            return []
        return await asyncio.to_thread(self._run, query, hits)


def make_reranker(settings: Settings) -> Reranker:
    if settings.rag_reranker == "cross-encoder":
        return CrossEncoderReranker(settings.rag_cross_encoder_model)
    if settings.rag_reranker == "hf-cross-encoder":
        return HfCrossEncoderReranker(settings.hf_rerank_model)
    return LexicalReranker()
