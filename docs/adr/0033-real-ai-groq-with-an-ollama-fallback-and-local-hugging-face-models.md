# ADR 0033: Real AI: Groq with an Ollama fallback, and local Hugging Face models

**Status:** Accepted · **Date:** 2026-12-19

## Context

Until now every deployment ran the fake provider; a real model meant Ollama on the author's laptop. A hosted demo on an
Oracle ARM VM (ADR 0031) needs answers from a real model without a paid API, and Groq's free tier gives one. It also
brings three problems: a free key has hard limits (requests and tokens per minute, requests per day), a hosted model
means data leaves the machine, and a provider that is down must not take the chat and the briefs with it. Search quality
was bound to a deterministic hash embedder and a word-overlap reranker, which proved the plumbing and not retrieval.

## Decision

- **A Groq provider over httpx** ([groq.py](../../AI/app/providers/groq.py)) next to the fake and Ollama ones, on the same
  three calls (`complete`, `agent_step`, `stream_chat`). The key is read from `GROQ_API_KEY` by `Settings`, goes only into
  the `Authorization` header, and appears in no message, log or response. Models are pinned from Groq's own `/models`
  list ([groq-models.json](../evidence/ai/groq-models.json)): `openai/gpt-oss-20b` for briefs and chat,
  `openai/gpt-oss-120b` to plan the agent's tool calls. A 429 is `ProviderRateLimitedError` carrying `retry-after`, a
  timeout is `ProviderTimeoutError`, a 5xx or an unreachable host is `ProviderUnavailableError`, any other failure is
  `ProviderError`. Groq's 400 `json_validate_failed` carries the text the model wrote: it is handed to the validator and its
  one retry as a bad answer, not reported as a bad request. A pooled connection Groq closed while idle is retried once.
- **A token bucket under the free allowance** ([bucket.py](../../AI/app/providers/bucket.py)): requests and tokens per
  minute (`GROQ_RPM`, `GROQ_TPM`, from the rate-limit headers a live call returned). A call that would wait longer than
  five seconds is a clean rate limit at once, not a queue.
- **A fallback** ([fallback.py](../../AI/app/providers/fallback.py)): `AI_FALLBACK_PROVIDER=ollama` makes Ollama answer
  when Groq is rate limited, too slow or down, and only then (a bad key or request is the operator's, and a bad answer
  is the validator's). The first provider gets 40% of the time so the second has some left; a stream is handed over only
  before its first piece. Each hand-over is one fixed log line and a `provider_fallback_total{frm,to,reason}` metric.
  `fake` is not an allowed fallback: a canned answer must never stand in for a model.
- **Local models for search through fastembed** (ONNX, no torch): the embedder `hf` (`BAAI/bge-small-en-v1.5`, 384
  dimensions) and the reranker `hf-cross-encoder` (`Xenova/ms-marco-MiniLM-L-6-v2`). They are downloaded into the AI
  image at build time (`/opt/models`, `HF_HUB_OFFLINE=1` at run time), so the running container needs no network for
  them; the sources are fixed by the pinned `fastembed==0.10.0`. The "I don't know" cut is per reranker
  (`RERANKER_MIN_SCORE`): the lexical and the cross-encoder scores are not on one scale.
- **One Qdrant collection per embedder and dimension** (already the rule: `collection_name`), so switching the embedder
  starts a new, empty collection that the worker's re-index fills, and vectors of one model are never searched with
  another's. The old collection stays until someone removes it.
- **The production overlay** ([docker-compose.prod.yml](../../docker-compose.prod.yml)) defaults the AI service to
  Groq, the Ollama fallback, `hf` and `hf-cross-encoder`, requires `GROQ_API_KEY`, and adds an `ollama` service (arm64
  image, uid 10003, 6 GB, models in a volume, nothing published) and a one-shot that pulls `llama3.2:3b`.
- **Data protection:** what leaves for Groq is exactly the minimal bundle (docs/ai.md#what-leaves-the-api); the request
  models refuse any other field, so an email, phone, user list or id outside the history is a 422 before any outbound
  call. The DPDP note is in [docs/security.md](../security.md#hosted-model-data-flow-and-the-dpdp-act).

## Alternatives rejected

- **Gemini or OpenAI as the hosted model.** Their free tiers are smaller or need billing set up; the project rule is no
  paid API. Groq's key is free and needs no card.
- **sentence-transformers for the local models.** It pulls torch (about 1 GB more in the image and a long ARM build);
  fastembed runs the same model families on ONNX.
- **Downloading the models on first use.** A first chat request would block on a download, and a locked-down network
  would break search in production; baking them in costs image size (measured below) and nothing at run time.
- **A fake fallback "so something always answers".** It would answer wrongly with confidence.
- **Failing over on every error.** A 401 would silently run the demo on a slow local model for weeks.

## Consequences

- The AI image grew from 395 MB to 899 MB ([image-size.txt](../evidence/ai/image-size.txt)), of which 152 MB are the models.
- Free-tier limits are real: the live key reported 8,000 tokens per minute and 100 requests per day on `gpt-oss-20b`
  ([groq-models.json](../evidence/ai/groq-models.json)). A busy demo will reach them and then runs on the fallback.
- Latency in the eval reports for Groq includes the eval's own waits for the free-tier limit; the first-token times are
  the provider's.
- Data sent to Groq is processed outside India and outside the owner's control; the bundle is minimal and synthetic in
  the demo, and real deployments must choose Ollama only (`AI_PROVIDER=ollama`) if that is unacceptable.
- The refusal cut for the cross-encoder (0.72) was chosen on a golden set of 22 answerable and 10 unanswerable questions:
  small, and to be re-measured on real usage.

## Proof

- Groq requests and errors: `AI/tests/test_groq.py::"test_complete_sends_the_schema_the_model_and_the_key_and_reads_the_answer"`;
  `AI/tests/test_groq.py::"test_a_429_is_a_rate_limit_that_carries_retry_after"`;
  `AI/tests/test_groq.py::"test_a_timeout_is_a_timeout"`;
  `AI/tests/test_groq.py::"test_a_5xx_is_unavailable_so_a_fallback_may_take_over"`;
  `AI/tests/test_groq.py::"test_a_4xx_is_a_plain_provider_error_not_unavailable"`;
  `AI/tests/test_groq.py::"test_a_400_whose_json_failed_the_schema_hands_the_text_to_the_validator_instead_of_failing"`;
  `AI/tests/test_groq.py::"test_a_connection_that_died_while_idle_is_retried_once"`;
  `AI/tests/test_groq.py::"test_stream_chat_yields_the_pieces_and_stops_at_done"`;
  `AI/tests/test_groq.py::"test_the_agent_step_uses_the_agent_model_and_the_plan_schema"`.
- The key never leaks: `AI/tests/test_groq.py::"test_no_error_message_ever_contains_the_key_or_the_request"`;
  `AI/tests/test_groq.py::"test_groq_is_chosen_by_config_and_needs_a_key"`;
  `AI/tests/test_groq_privacy.py::"test_the_outbound_request_holds_the_bundle_and_nothing_else"`.
- Only the bundle leaves: `AI/tests/test_groq_privacy.py::"test_fields_outside_the_bundle_are_refused_and_nothing_is_sent"`;
  `AI/tests/test_groq_privacy.py::"test_lead_and_history_items_refuse_contact_fields_too"`.
- The bucket: `AI/tests/test_bucket.py::"test_a_short_bucket_waits_for_the_refill"`;
  `AI/tests/test_bucket.py::"test_a_wait_longer_than_the_callers_time_is_a_rate_limit_with_the_wait_named"`; a property over
  random call sizes and gaps: `AI/tests/test_bucket.py::"test_over_any_minute_the_bucket_never_lets_through_more_than_it_allows"`;
  the Groq provider asks it first: `AI/tests/test_groq.py::"test_the_bucket_is_asked_first_and_a_dry_one_never_reaches_the_network"`.
- The fallback: `AI/tests/test_fallback.py::"test_the_second_provider_answers_when_the_first_is_limited_slow_or_down"`;
  `AI/tests/test_fallback.py::"test_a_plain_provider_error_is_not_hidden_behind_the_fallback"`;
  `AI/tests/test_fallback.py::"test_the_first_gets_only_its_share_of_the_time_so_the_second_has_some_left"`;
  `AI/tests/test_fallback.py::"test_a_stream_that_fails_before_any_text_continues_on_the_second"`;
  `AI/tests/test_fallback.py::"test_a_stream_that_fails_midway_is_not_restarted_on_the_second"`;
  `AI/tests/test_fallback.py::"test_the_fake_provider_cannot_be_the_fallback"`;
  `AI/tests/test_fallback.py::"test_the_service_counts_each_fallback_as_a_metric"`.
- The local models: `AI/tests/test_hf_models.py::"test_it_embeds_in_order_and_loads_the_model_once"`;
  `AI/tests/test_hf_models.py::"test_a_model_that_cannot_load_or_run_is_an_embed_error_without_the_text"`;
  `AI/tests/test_hf_models.py::"test_the_hf_reranker_squashes_logits_to_0_1_and_orders_relevant_first"`;
  with the real models when cached: `AI/tests/test_hf_models.py::"test_the_real_models_rank_a_relevant_passage_above_an_irrelevant_one"`;
  the baked image works with the network off: [image-offline-embed.txt](../evidence/ai/image-offline-embed.txt).
- Old vectors are never searched with a new embedder: `AI/tests/test_hf_models.py::"test_each_embedder_has_its_own_qdrant_collection_so_old_vectors_are_never_searched_with_new_ones"`.
- The refusal cut follows the reranker and the saved eval: `AI/tests/test_hf_models.py::"test_the_refusal_threshold_follows_the_reranker_and_an_explicit_value_wins"`;
  `AI/tests/test_hf_models.py::"test_the_hf_threshold_is_the_one_the_saved_eval_chose"`.
- The overlay defaults and its secrets: [prod-overlay-proof.sh](../../scripts/ci/prod-overlay-proof.sh) (`config`:
  [prod-overlay-config-proof.txt](../evidence/ai/prod-overlay-config-proof.txt)).
- The image has no HIGH or CRITICAL finding: [trivy-ai-phase3.txt](../evidence/ai/trivy-ai-phase3.txt).
- AI line coverage is 98%, gated at 95% in CI: [pytest-coverage.txt](../evidence/ai/pytest-coverage.txt).
