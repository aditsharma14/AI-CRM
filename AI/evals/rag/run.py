"""Retrieval quality on the golden set, offline on the fake provider: recall@5, MRR, and the "I don't know" threshold.
The notebook (notebooks/01_rag.ipynb) calls these functions; tests/test_rag_eval.py asserts the same numbers."""

import asyncio
import json
from pathlib import Path

from app.rag.embeddings import HashEmbedder
from app.rag.rerank import LexicalReranker
from app.rag.retrieve import retrieve
from app.rag.store import Store
from app.rag.text import chunk

GOLDEN = json.loads((Path(__file__).parent / "golden.json").read_text(encoding="utf-8"))
ORG, OTHER_ORG = "golden-org", "other-org"


async def build_store() -> Store:
    embedder = HashEmbedder()
    store = Store("", embedder.id, embedder.dim)
    for org in (ORG, OTHER_ORG):  # a second tenant with the same text: it must never show up in results
        for rec in GOLDEN["records"]:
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


async def evaluate() -> dict:
    embedder, reranker, store = HashEmbedder(), LexicalReranker(), await build_store()

    async def ask(query: str):
        return await retrieve(
            store=store, embedder=embedder, reranker=reranker, org_id=ORG, query=query, candidates=20, top_k=50
        )

    hits_at_5, reciprocal, best_answerable = 0, 0.0, []
    for item in GOLDEN["answerable"]:
        ranked: list[str] = []
        for s in await ask(item["q"]):
            if s.hit.record_id not in ranked:
                ranked.append(s.hit.record_id)
        first = next((i for i, r in enumerate(ranked, 1) if r in item["relevant"]), None)
        hits_at_5 += int(first is not None and first <= 5)
        reciprocal += 1 / first if first else 0.0
        top = (await ask(item["q"]))[0]
        best_answerable.append(top.score if top.hit.record_id in item["relevant"] else 0.0)
    best_unanswerable = [((await ask(q)) or [None])[0] for q in GOLDEN["unanswerable"]]
    unanswerable = [s.score if s else 0.0 for s in best_unanswerable]
    n = len(GOLDEN["answerable"])
    # The threshold: the cut that gets the most decisions right (answer the answerable, refuse the rest). Ties go to the
    # middle of the plateau, so a small score shift moves it least.
    grid = [i / 100 for i in range(0, 101)]
    correct = [sum(s >= t for s in best_answerable) + sum(s < t for s in unanswerable) for t in grid]
    best = max(correct)
    plateau = [t for t, c in zip(grid, correct, strict=True) if c == best]
    threshold = round(plateau[len(plateau) // 2], 2)
    return {
        "recall_at_5": hits_at_5 / n,
        "mrr": reciprocal / n,
        "answerable_scores": [round(s, 2) for s in best_answerable],
        "unanswerable_scores": [round(s, 2) for s in unanswerable],
        "threshold": threshold,
        "answered_correctly": sum(s >= threshold for s in best_answerable),
        "refused_correctly": sum(s < threshold for s in unanswerable),
        "n_answerable": n,
        "n_unanswerable": len(unanswerable),
    }


def run() -> dict:
    return asyncio.run(evaluate())


if __name__ == "__main__":
    print(json.dumps(run(), indent=2))
