# AI service down

**Shows as:** `ChatTtftBurnRate*`, API logs with `AI_UNAVAILABLE` (503) or `AI_BAD_OUTPUT` (502), chat and brief requests
answered 503, an empty "why this score". (A service that is up but slow shows as the first-token alert and briefs that take
long; one that is gone shows as 503s at once.)

**What degrades, and what does not.** The AI service is optional by design ([ADR 0018](../adr/0018-chat-streams-from-express-to-the-ai-service.md)):
the CRM itself (leads, deals, board, import, webhooks) does not call it. With the service gone (drilled, [the postmortem](drills/2026-12-13-ai-service-down.md))
chat and "generate brief" both answer 503 `AI_UNAVAILABLE` in the usual envelope within tens of milliseconds, and the CRM
pages answer as before. A service that accepts the connection but never answers is cut off by `AI_TIMEOUT_MS` (not drilled).
Lead scores keep their last value. The chat's retrieval comes from Qdrant through the AI service, so it has nothing to cite while the service is down.

1. **Which part is down?** `docker compose ps ai qdrant`, `docker compose logs --tail 100 ai`. The AI service's own health
   is `GET :8000/health` from inside the network (no host port is published).
2. **Qdrant down.** The AI service answers, but retrieval fails: chat answers without sources or fails; restart `qdrant`.
   The index is rebuilt by the search-index jobs; nothing in MongoDB is lost.
3. **Model slow or unloaded (Ollama).** First token takes seconds while the model loads; keep it loaded with
   `OLLAMA_KEEP_ALIVE`, or run the fake provider (`AI_PROVIDER=fake`) to prove the plumbing.
4. **Kill switch.** `AI_ENABLED=false` on the api and worker turns every AI feature off with a clear error instead of a
   timeout; use it when the service will be down for a while, so users do not wait for a timeout.
5. **A wrong token.** `AI_INTERNAL_TOKEN` must be the same on the api, the worker and the AI service; a mismatch is a 401
   from the AI service, shown as `AI_UNAVAILABLE`.

**Over when:** a chat message streams an answer and the brief queue drains ([queue backlog](queue-backlog.md)).

## Chat answers that end in an error

**Shows as:** the ticket alert `ChatAnswersFailing` (more than 5 answers in 15 minutes with `chat_answers_total{status="error"}` on the API's
Prometheus listener). With `AGENT_ENABLED=true` the chat plans its first step before it answers, so an AI service or Qdrant that is down shows as a
`200` stream that ends in an `error` frame (`AI_UNAVAILABLE`), not as a 503: the 5xx availability SLO cannot see it, which is why this alert
exists (audit R1-10). The question is saved in its thread either way.

1. **Is it the AI service?** `docker compose ps ai`, then the steps under "Shows as" at the top of this page.
2. **Is it Qdrant?** `docker compose ps qdrant`; a stopped Qdrant fails the retrieval step of every question.
3. **Is it the provider?** The same alert fires for a wrong or expired `GROQ_API_KEY` when no fallback is configured; see "Provider fallbacks".

**Over when:** the counter stops rising and a chat message streams an answer.

## Provider fallbacks

**Shows as:** the ticket alert `AiProviderFallbacks` (more than 5 in 15 minutes of `provider_fallback_total`, labelled by
`from_provider`, `to_provider` and `reason`, on the AI service's Prometheus listener) and `provider_fallback` lines in the AI log.
It means the free Groq tier answered `rate_limited` or `unavailable` and the local Ollama model took over
([ADR 0033](../adr/0033-real-ai-groq-with-an-ollama-fallback-and-local-hugging-face-models.md)). Drilled: [the Groq outage](drills/2026-12-20-groq-down.md).

1. **Read the reason label.** `rate_limited`: the free tier's requests or tokens per minute are used up; lower `GROQ_RPM` /
   `GROQ_TPM` to what the tier allows, or wait. `unavailable`: Groq is down or the key is wrong; check the key is set and the provider status page.
2. **Is the fallback healthy?** The first call after a quiet period loads the Ollama model and can take over a minute on a CPU
   (drilled); keep it loaded with `OLLAMA_KEEP_ALIVE`. Raise `AI_TIMEOUT_MS` if answers are cut off.
3. **No fallback configured** (`AI_FALLBACK_PROVIDER=none`): the same failure is 503 `AI_UNAVAILABLE`, see above.

**Over when:** the counter stops rising and chat answers come from the main provider again.
