# AI service down

**Shows as:** `ChatTtftBurnRate*`, API logs with `AI_UNAVAILABLE` (503) or `AI_BAD_OUTPUT` (502), a brief that stays
"generating" and then fails, an empty "why this score".

**What degrades, and what does not.** The AI service is optional by design ([ADR 0018](../adr/0018-chat-streams-from-express-to-the-ai-service.md)):
the CRM itself (leads, deals, board, import, webhooks) does not call it. Chat answers 503 `AI_UNAVAILABLE` in the usual
envelope and does not hang (the call has a timeout, `AI_TIMEOUT_MS`); briefs fail and can be asked again; lead scores keep their
last value. The chat's retrieval comes from Qdrant through the AI service, so it has nothing to cite while the service is down.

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
