# ADR 0017: Hybrid retrieval, a rerank, and an "I don't know" threshold chosen from a golden set

**Status:** Accepted · **Date:** 2026-12-10

## Context

CRM text mixes prose ("asked for a discount on a three year term") with exact tokens (a contract reference, a name). Dense
vectors find the first and miss the second; keyword search does the reverse. A chat that always answers also invents things
when nothing in the CRM is relevant.

## Decision

- **Dense and sparse in one Qdrant query.** `AI/app/rag/store.py::Store.search` sends two prefetch legs (the dense vector,
  and a sparse term-frequency vector with Qdrant's IDF modifier, `AI/app/rag/text.py::sparse_vector`), each carrying the org
  filter, fused by Qdrant with reciprocal rank fusion in the Query API.
- **Rerank the candidates.** `AI/app/rag/retrieve.py::retrieve` scores the fused candidates with a reranker that returns
  0 to 1: the built-in lexical one (`AI/app/rag/rerank.py::LexicalReranker`, used by CI and the demo) or a local
  cross-encoder (`AI/app/rag/rerank.py::CrossEncoderReranker`, `RAG_RERANKER=cross-encoder`, installed by hand).
- **Say "I don't know" below a threshold.** If the best rerank score is under `rag_min_score`
  (`AI/app/config.py::Settings`), the model is not called, no record is cited and the fixed answer is returned
  (`AI/app/rag/chat.py::answer_stream`). The value is chosen in `AI/notebooks/01_rag.ipynb` from the golden set
  (`AI/evals/rag/golden.json`: 22 answerable questions, of them 6 paraphrases and 4 about near-miss distractor records; 10 the CRM cannot answer, of them 4 near-miss and 1 whose only match is in another tenant; a second tenant with the same records and look-alikes of its own) and
  pinned in config; a test fails when the two disagree.
- **Records are data.** The prompt wraps each record in a delimiter with a per-request random tag, neutralises `<` and `>`
  in record text, tells the model not to follow instructions in records, drops links that are not in the sources as the
  answer streams, and keeps a citation only if it points at a record retrieved for the question
  (`AI/app/rag/chat.py::build_messages`, `AI/app/rag/chat.py::LinkGuard`).

## Alternatives rejected

- **A client-side BM25 library next to the dense search.** Two result lists to merge outside the store, and the org filter
  would have to be repeated on a second path; the sparse leg in Qdrant keeps one filtered function.
- **A fixed threshold copied from a blog post.** Scores depend on the embedder and reranker; the cut is measured on this
  data and re-derived by the notebook when either changes.
- **Rely on the prompt alone against injection.** A model can be talked out of its instructions; the output checks and the
  citation rule hold even when it is.

## Consequences

- On the offline set: recall@5 1.0, MRR 0.943 (direct 1.0, paraphrase 0.792, near-miss 1.0), no record of another tenant in
  any result, threshold 0.2, 19 of 22 answerable questions answered and all 5 off-topic ones refused. The lexical reranker
  cannot refuse near-misses: a made-up customer sharing words with real records scores 0.28 to 0.64, above the three
  paraphrases it already loses (0.0 to 0.21), so 0 of 5 near-miss and cross-tenant-only questions are refused (they get an
  answer from a wrong own-org record, never from another tenant's). The threshold guards off-topic questions only; the
  cross-encoder has not been run on this set, and a deployment on it should re-run the notebook and pin its own value.
- RRF scores are ranks, not confidences: only the rerank score can gate an answer.

## Proof

- `AI/tests/test_rag.py::"test_the_sparse_leg_finds_a_rare_exact_term"`
- `AI/tests/test_rag.py::"test_below_the_threshold_it_says_it_does_not_know_and_never_calls_the_model"`
- `AI/tests/test_rag.py::"test_records_are_delimited_data_and_cannot_forge_the_delimiter"`
- `AI/tests/test_rag.py::"test_an_obedient_model_cannot_make_the_service_emit_a_link_or_a_forged_citation"`
- `AI/tests/test_rag.py::"test_an_answer_cites_only_records_that_were_retrieved"`
- `AI/tests/test_rag_eval.py::"test_notebook_runs_offline_and_its_threshold_is_the_one_pinned_in_config"`
