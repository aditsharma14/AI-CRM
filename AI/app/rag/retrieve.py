"""Retrieve: embed the query, hybrid-search the org's chunks, rerank, keep the best few. An answer is allowed only
when the best rerank score reaches the pinned threshold."""

from dataclasses import dataclass

from app.rag.embeddings import Embedder
from app.rag.rerank import Reranker
from app.rag.store import Hit, Store


@dataclass(frozen=True)
class Scored:
    hit: Hit
    score: float


async def retrieve(
    *, store: Store, embedder: Embedder, reranker: Reranker, org_id: str, query: str, candidates: int, top_k: int
) -> list[Scored]:
    [vec] = await embedder.embed([query])
    hits = await store.search(org_id=org_id, dense=vec, sparse_text=query, limit=candidates)
    if not hits:
        return []
    scores = await reranker.score(query, hits)
    ranked = sorted(zip(hits, scores, strict=True), key=lambda p: (-p[1], p[0].fused_rank))
    return [Scored(h, s) for h, s in ranked[:top_k]]
