# Game-day drills

Each page is a drill that was actually run, written up without blame: what happened, what held, what did not, and what
changes. A drill that was not run has no page. The harness is [drill.mjs](../../../scripts/chaos/drill.mjs) (local only: real
processes over a local MongoDB; see [testing.md](../../testing.md#chaos)).

| Date | Drill | Runbook |
|---|---|---|
| 2026-12-13 | [The worker dies and nobody notices](2026-12-13-worker-down.md) | [worker-stuck](../worker-stuck.md) |
| 2026-12-13 | [The AI service goes away](2026-12-13-ai-service-down.md) | [ai-down](../ai-down.md) |
| 2026-12-13 | [A webhook receiver hangs](2026-12-13-webhook-receiver-hangs.md) | [webhook-dead-letters](../webhook-dead-letters.md) |
| 2026-12-20 | [MongoDB goes away](2026-12-20-mongo-down.md) | [api-down](../api-down.md) |
| 2026-12-20 | [The search index (Qdrant) goes away](2026-12-20-qdrant-down.md) | [ai-down](../ai-down.md) |
| 2026-12-20 | [The AI service hangs](2026-12-20-ai-hung.md) | [ai-down](../ai-down.md) |
| 2026-12-20 | [Groq goes away, the local model takes over](2026-12-20-groq-down.md) | [ai-down](../ai-down.md#provider-fallbacks) |

The 2026-12-20 drills ran against the real compose stack with [docker-drill.mjs](../../../scripts/chaos/docker-drill.mjs).
