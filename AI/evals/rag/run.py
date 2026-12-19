"""Retrieval quality on the golden set, offline on the fake provider: recall@5, MRR, and the "I don't know" threshold.
The notebook (notebooks/01_rag.ipynb) calls these functions; tests/test_rag_eval.py asserts the same numbers."""

import asyncio
import json
import sys
from pathlib import Path

from app.rag.embeddings import Embedder, HashEmbedder
from app.rag.rerank import LexicalReranker, Reranker
from app.rag.retrieve import retrieve
from app.rag.store import Store
from app.rag.text import chunk

GOLDEN = json.loads((Path(__file__).parent / "golden.json").read_text(encoding="utf-8"))
ORG, OTHER_ORG = "golden-org", "other-org"


async def build_store(embedder: Embedder | None = None) -> Store:
    embedder = embedder or HashEmbedder()
    store = Store("", embedder.id, embedder.dim)
    # A second tenant holds the same records, plus look-alikes of its own (`other_org_records`): none may ever surface.
    for org, records in ((ORG, GOLDEN["records"]), (OTHER_ORG, GOLDEN["records"] + GOLDEN["other_org_records"])):
        for rec in records:
            pieces = chunk(rec["text"]) or [rec["title"]]
            await store.upsert_record(
                org_id=org,
                record_type=rec["type"],
                record_id=rec["id"],
                version=1,
                title=rec["title"],
                chunks=pieces,
                vectors=await embedder.embed([f"{rec['title']}\n{p}" for p in pieces]),
            )
    return store


async def evaluate(embedder: Embedder | None = None, reranker: Reranker | None = None) -> dict:
    embedder, reranker = embedder or HashEmbedder(), reranker or LexicalReranker()
    store = await build_store(embedder)
    own_ids = {r["id"] for r in GOLDEN["records"]}
    leaks = 0

    async def ask(query: str):
        nonlocal leaks
        found = await retrieve(
            store=store, embedder=embedder, reranker=reranker, org_id=ORG, query=query, candidates=20, top_k=50
        )
        leaks += sum(s.hit.record_id not in own_ids for s in found)
        return found

    per_kind: dict[str, dict[str, float]] = {}
    best_answerable: list[float] = []
    for item in GOLDEN["answerable"]:
        found = await ask(item["q"])
        ranked: list[str] = []
        for s in found:
            if s.hit.record_id not in ranked:
                ranked.append(s.hit.record_id)
        first = next((i for i, r in enumerate(ranked, 1) if r in item["relevant"]), None)
        stats = per_kind.setdefault(item["kind"], {"n": 0, "hits": 0, "rr": 0.0})
        stats["n"] += 1
        stats["hits"] += int(first is not None and first <= 5)
        stats["rr"] += 1 / first if first else 0.0
        best_answerable.append(found[0].score if found[0].hit.record_id in item["relevant"] else 0.0)

    async def top_scores(questions: list[str]) -> list[float]:
        tops = [await ask(q) for q in questions]
        return [found[0].score if found else 0.0 for found in tops]

    groups = {
        "unanswerable": await top_scores(GOLDEN["unanswerable"]),
        "near_miss_unanswerable": await top_scores(GOLDEN["near_miss_unanswerable"]),
        "cross_org_unanswerable": await top_scores(GOLDEN["cross_org_unanswerable"]),
    }
    refused = [s for scores in groups.values() for s in scores]
    n = len(GOLDEN["answerable"])
    # The threshold: the cut that gets the most decisions right (answer the answerable, refuse the rest). Ties go to the
    # middle of the plateau, so a small score shift moves it least.
    grid = [i / 100 for i in range(0, 101)]
    correct = [sum(s >= t for s in best_answerable) + sum(s < t for s in refused) for t in grid]
    plateau = [t for t, c in zip(grid, correct, strict=True) if c == max(correct)]
    threshold = round(plateau[len(plateau) // 2], 2)
    return {
        "recall_at_5": round(sum(k["hits"] for k in per_kind.values()) / n, 3),
        "mrr": round(sum(k["rr"] for k in per_kind.values()) / n, 3),
        "by_kind": {
            kind: {"n": int(k["n"]), "recall_at_5": round(k["hits"] / k["n"], 3), "mrr": round(k["rr"] / k["n"], 3)}
            for kind, k in per_kind.items()
        },
        "cross_org_hits": leaks,
        "answerable_scores": [round(s, 2) for s in best_answerable],
        "refused_scores": {k: [round(s, 2) for s in v] for k, v in groups.items()},
        "threshold": threshold,
        "answered_correctly": sum(s >= threshold for s in best_answerable),
        "refused_correctly": {k: sum(s < threshold for s in v) for k, v in groups.items()},
        "n_answerable": n,
        "n_refusable": {k: len(v) for k, v in groups.items()},
    }


def run() -> dict:
    return asyncio.run(evaluate())


if __name__ == "__main__":
    # `python -m evals.rag.run --hf` measures the local Hugging Face models on the same golden set (docs/ai.md).
    if "--hf" in sys.argv:
        from app.config import Settings
        from app.rag.embeddings import make_embedder
        from app.rag.rerank import make_reranker

        s = Settings(ai_internal_token="x" * 20, ai_embedder="hf", rag_reranker="hf-cross-encoder", _env_file=None)  # type: ignore[call-arg]
        print(json.dumps(asyncio.run(evaluate(make_embedder(s), make_reranker(s))), indent=2))
    else:
        print(json.dumps(run(), indent=2))
