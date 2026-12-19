"""Settings from the environment (and AI/.env): provider choice, model, limits, price, the internal token."""

from functools import lru_cache
from typing import Literal

from pydantic import Field, SecretStr, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

# The "I don't know" cut per reranker, each the plateau centre on the golden set (evals/rag/run.py; the lexical one is
# also pinned to the notebook by tests/test_rag_eval.py). The scores of the two kinds are not on one scale.
RERANKER_MIN_SCORE = {"lexical": 0.2, "cross-encoder": 0.2, "hf-cross-encoder": 0.72}


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    # production: the deploy overlay sets it (docker-compose.prod.yml). It turns on the checks a laptop does not need:
    # Qdrant must be a real server with an API key (ADR 0031).
    app_env: Literal["development", "production"] = "development"

    # Shared secret Express sends as X-Internal-Token. Required: the service refuses to start without one, so it is
    # never reachable unauthenticated by mistake.
    ai_internal_token: SecretStr = Field(min_length=16)

    # fake: deterministic, offline (tests, CI, compose, the demo). ollama: a real model running locally. groq: Groq's
    # free tier over HTTPS (needs GROQ_API_KEY; the minimal bundle leaves the machine: docs/security.md, docs/ai.md).
    ai_provider: Literal["fake", "ollama", "groq"] = "fake"
    # What answers when the main provider is rate limited, times out or is down. "fake" is not a choice here on
    # purpose: a canned answer must never stand in for a model in production.
    ai_fallback_provider: Literal["none", "ollama"] = "none"

    # Groq (ADR 0033). The key comes from the environment only. Models are pinned (chosen from GET /models, saved in
    # docs/evidence/ai/groq-models.json): a smaller one for briefs and chat, a larger one to plan the agent's tools.
    groq_api_key: SecretStr = SecretStr("")
    groq_url: str = "https://api.groq.com/openai/v1"
    groq_model: str = "openai/gpt-oss-20b"
    groq_agent_model: str = "openai/gpt-oss-120b"
    # The free tier's allowance as seen in its rate-limit headers; the bucket keeps us under it (providers/bucket.py).
    groq_rpm: int = Field(default=30, ge=1, le=10_000)
    groq_tpm: int = Field(default=8000, ge=100, le=1_000_000)
    # Reasoning models spend part of this on thinking before the answer, so it is larger than ai_max_output_tokens.
    groq_max_completion_tokens: int = Field(default=2048, ge=256, le=32_000)
    groq_reasoning_effort: Literal["low", "medium", "high"] = "low"

    ollama_url: str = "http://localhost:11434"
    # Picked for a CPU-only laptop (docs/ai.md): 2 GB, Hindi among its official languages.
    ollama_model: str = "llama3.2:3b"
    # The chat agent's planner: tool choice and arguments need more than the 3B model has (docs/ai.md, agent evals).
    ollama_agent_model: str = "llama3.1:8b"
    # Context window to request; must hold the whole prompt (Express caps the history at about 12,000 characters).
    ollama_num_ctx: int = Field(default=8192, ge=2048, le=131072)
    ollama_keep_alive: str = "30m"
    # Thinking models (qwen3): false turns thinking off, which saves many seconds on a CPU. Unset: the field is not
    # sent and the model's default applies (llama3.2 has no thinking mode).
    ollama_think: bool | None = None

    # RAG (docs/ai.md#chat). Embedder: fake-hash (CI, demo) or Ollama's nomic-embed-text. Qdrant: empty means an
    # in-process store (tests, a single-process dev run); compose sets the server's URL.
    ai_embedder: Literal["fake", "ollama", "hf"] = "fake"
    ollama_embed_model: str = "nomic-embed-text"
    qdrant_url: str = ""
    # Sent as the `api-key` header on every Qdrant call. Empty (development) sends nothing.
    qdrant_api_key: SecretStr = SecretStr("")
    # lexical: the small built-in reranker (CI). cross-encoder: a local sentence-transformers model, installed by hand.
    rag_reranker: Literal["lexical", "cross-encoder", "hf-cross-encoder"] = "lexical"
    rag_cross_encoder_model: str = "cross-encoder/ms-marco-MiniLM-L-6-v2"
    # Local ONNX models through fastembed (no GPU, no network at run time once baked into the image: ADR 0033).
    hf_embed_model: str = "BAAI/bge-small-en-v1.5"
    hf_embed_dim: int = Field(default=384, ge=8, le=4096)
    hf_rerank_model: str = "Xenova/ms-marco-MiniLM-L-6-v2"
    rag_top_k: int = Field(default=5, ge=1, le=20)
    rag_candidates: int = Field(default=20, ge=5, le=100)
    # Below this rerank score for the best chunk the chat says it does not know. Chosen from the golden set in
    # AI/notebooks/01_rag.ipynb; tests/test_rag_eval.py fails if the notebook's numbers and this value part.
    # Unset: the value measured for the chosen reranker (RERANKER_MIN_SCORE below); set it to override.
    rag_min_score: float = Field(default=-1.0, le=1)

    # Observability (docs/DESIGN.md#observability). Traces are off unless OTEL_ENABLED=true; the metrics listener is a
    # port of its own (never 8000), 0 turns it off, and the host is loopback unless compose sets 0.0.0.0.
    otel_enabled: bool = False
    otel_exporter_otlp_endpoint: str = "http://localhost:4318"
    otel_traces_sampler_arg: float = Field(default=1.0, ge=0, le=1)
    ai_metrics_port: int = Field(default=9466, ge=0, le=65535)
    ai_metrics_host: str = "127.0.0.1"

    ai_max_output_tokens: int = Field(default=800, ge=128, le=8000)
    # One attempt gets this whole budget; Express aborts a little later (its AI_TIMEOUT_MS plus a margin). 90 s: the
    # measured p95 of llama3.2:3b on a CPU is 52,277 ms, its slowest brief 56,331 ms (docs/ai.md#results).
    ai_timeout_ms: int = Field(default=90_000, ge=1000, le=300_000)

    # USD per million tokens. Zero: both providers are free. A paid hosted model needs only these and a provider.
    ai_price_input_per_mtok: float = Field(default=0.0, ge=0)
    ai_price_output_per_mtok: float = Field(default=0.0, ge=0)

    @model_validator(mode="after")
    def _default_refusal_threshold(self) -> "Settings":
        if self.rag_min_score < 0:
            self.rag_min_score = RERANKER_MIN_SCORE[self.rag_reranker]
        return self

    @model_validator(mode="after")
    def _groq_needs_a_key(self) -> "Settings":
        if self.ai_provider == "groq" and not self.groq_api_key.get_secret_value():
            raise ValueError("GROQ_API_KEY is required when AI_PROVIDER=groq")
        return self

    @model_validator(mode="after")
    def _production_needs_a_secured_qdrant(self) -> "Settings":
        if self.app_env == "production":
            if not self.qdrant_url:
                raise ValueError(
                    "QDRANT_URL is required in production (the in-process store forgets its data on restart)"
                )
            if not self.qdrant_api_key.get_secret_value():
                raise ValueError("QDRANT_API_KEY is required in production")
        return self


@lru_cache
def get_settings() -> Settings:
    return Settings()  # type: ignore[call-arg]  # values come from the environment
