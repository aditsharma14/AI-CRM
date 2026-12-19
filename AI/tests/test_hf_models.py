"""The local Hugging Face models (fastembed, ONNX) behind the embedder and reranker interfaces, with the model objects
stubbed so no download happens; one test uses the real models when they are already on disk."""

import asyncio
import math
import os

import pytest

from app.config import Settings
from app.rag.embeddings import EmbedError, HfEmbedder, make_embedder
from app.rag.rerank import HfCrossEncoderReranker, LexicalReranker, make_reranker
from app.rag.store import Hit, collection_name

from .conftest import TOKEN


def settings(**kw) -> Settings:
    return Settings(ai_internal_token=TOKEN, _env_file=None, **kw)  # type: ignore[call-arg]


class StubTextModel:
    def __init__(self, dim: int = 384) -> None:
        self.dim, self.calls = dim, []

    def embed(self, texts):
        self.calls.append(list(texts))
        for i, _ in enumerate(texts):
            yield [float(i + 1)] + [0.0] * (self.dim - 1)


class StubCross:
    def rerank_pairs(self, pairs):
        # relevance = 1 when the passage contains the query's first word, else a low score; raw logits, not 0..1
        return [4.0 if q.split()[0].lower() in p.lower() else -4.0 for q, p in pairs]


def hit(text: str, title: str = "t") -> Hit:
    return Hit(record_type="note", record_id="1", chunk_idx=0, title=title, text=text, fused_rank=1)


def test_the_hf_embedder_names_its_model_and_dimension() -> None:
    e = HfEmbedder("BAAI/bge-small-en-v1.5", 384, model_factory=lambda: StubTextModel())
    assert e.id == "hf-baai-bge-small-en-v1-5"
    assert e.dim == 384


def test_it_embeds_in_order_and_loads_the_model_once() -> None:
    stub = StubTextModel()
    e = HfEmbedder("BAAI/bge-small-en-v1.5", 384, model_factory=lambda: stub)
    first = asyncio.run(e.embed(["a", "b"]))
    asyncio.run(e.embed(["c"]))
    assert [v[0] for v in first] == [1.0, 2.0]
    assert stub.calls == [["a", "b"], ["c"]]


def test_a_wrong_size_vector_is_an_embed_error() -> None:
    e = HfEmbedder("m", 384, model_factory=lambda: StubTextModel(dim=10))
    with pytest.raises(EmbedError, match="unexpected shape"):
        asyncio.run(e.embed(["a"]))


def test_a_model_that_cannot_load_or_run_is_an_embed_error_without_the_text() -> None:
    def broken():
        raise OSError("no such file for secret text")

    with pytest.raises(EmbedError) as err:
        asyncio.run(HfEmbedder("m", 384, model_factory=broken).embed(["secret text"]))
    assert "secret text" not in str(err.value)


def test_make_embedder_picks_hf_from_config_and_the_model_name() -> None:
    e = make_embedder(settings(ai_embedder="hf", hf_embed_model="BAAI/bge-small-en-v1.5"))
    assert isinstance(e, HfEmbedder) and e.dim == 384


def test_each_embedder_has_its_own_qdrant_collection_so_old_vectors_are_never_searched_with_new_ones() -> None:
    names = {
        collection_name("fake-hash", 256),
        collection_name("ollama-nomic-embed-text", 768),
        collection_name("hf-baai-bge-small-en-v1-5", 384),
        collection_name("hf-baai-bge-small-en-v1-5", 512),  # a model of the same family with another size
    }
    assert len(names) == 4


def test_the_hf_reranker_squashes_logits_to_0_1_and_orders_relevant_first() -> None:
    r = HfCrossEncoderReranker("m", model_factory=lambda: StubCross())
    scores = asyncio.run(r.score("renewal terms", [hit("the renewal terms were agreed"), hit("lunch menu")]))
    assert all(0.0 <= s <= 1.0 for s in scores)
    assert scores[0] > 0.9 > 0.1 > scores[1]
    assert scores[0] == pytest.approx(1 / (1 + math.exp(-4.0)))


def test_make_reranker_picks_hf_from_config_and_keeps_lexical_the_default() -> None:
    assert isinstance(make_reranker(settings()), LexicalReranker)
    assert isinstance(make_reranker(settings(rag_reranker="hf-cross-encoder")), HfCrossEncoderReranker)


@pytest.mark.skipif(
    not os.environ.get("HF_MODELS_ON_DISK"), reason="set HF_MODELS_ON_DISK=1 once the models are cached"
)
def test_the_real_models_rank_a_relevant_passage_above_an_irrelevant_one() -> None:
    s = settings(ai_embedder="hf", rag_reranker="hf-cross-encoder")
    e, r = make_embedder(s), make_reranker(s)
    vecs = asyncio.run(e.embed(["quarterly pricing proposal", "pricing proposal for Q3", "team lunch menu"]))
    assert len(vecs[0]) == 384
    dot = lambda a, b: sum(x * y for x, y in zip(a, b, strict=True))  # noqa: E731
    assert dot(vecs[0], vecs[1]) > dot(vecs[0], vecs[2])
    scores = asyncio.run(r.score("pricing proposal", [hit("the Q3 pricing proposal was sent"), hit("lunch menu")]))
    assert scores[0] > scores[1]


def test_the_refusal_threshold_follows_the_reranker_and_an_explicit_value_wins() -> None:
    """The lexical and the cross-encoder scores sit on different scales: 0.2 would never refuse with the latter. The
    values are the plateau centres measured on the golden set (evals/results/2026-12-19-rag-*.json)."""
    assert settings().rag_min_score == 0.2
    assert settings(rag_reranker="hf-cross-encoder").rag_min_score == 0.72
    assert settings(rag_reranker="hf-cross-encoder", rag_min_score=0.5).rag_min_score == 0.5


def test_the_hf_threshold_is_the_one_the_saved_eval_chose() -> None:
    import json  # noqa: PLC0415
    from pathlib import Path  # noqa: PLC0415

    saved = json.loads(
        (Path(__file__).parents[1] / "evals/results/2026-12-19-rag-hf-bge-small-minilm.json").read_text()
    )
    assert settings(rag_reranker="hf-cross-encoder").rag_min_score == saved["threshold"]
