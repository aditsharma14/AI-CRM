# Runbooks

One page per thing that goes wrong. Each starts with how it shows up (the alert), then what to check in order, how to
fix it, and how to know it is over. Alerts link here from [rules.yml](../../observability/prometheus/rules.yml); the
dashboards and the general routine are in [slo.md](../slo.md#responding-to-an-alert).

| Page | Alerts | In one line |
|---|---|---|
| [API down or erroring](api-down.md) | `ApiAvailabilityBurnRate*`, `ApiLatencyBurnRate*`, `TargetDown` (api) | health, logs by trace id, Mongo, the last deploy |
| [Worker stuck](worker-stuck.md) | `BriefQueueStuck`, `JobLeasesExpiring`, `TargetDown` (worker) | heartbeat, leases, restart is safe |
| [Queue backlog](queue-backlog.md) | `JobCompletionBurnRate*` | depth vs run time, scale workers, AI latency |
| [Webhook dead letters](webhook-dead-letters.md) | `WebhookDeadDeliveries`, the in-app notification "switched off" | find, fix the receiver, redeliver or purge |
| [AI service down](ai-down.md) | `ChatTtftBurnRate*`, `AiProviderFallbacks`, `ChatAnswersFailing`, `AI_UNAVAILABLE` in the API logs | what degrades, what keeps working, the kill switch |
| [MongoDB full or throttled](mongo-full-or-throttled.md) | `ApiLatencyBurnRate*` with a healthy API, `TargetDown` (mongo) | disk, Atlas M0 limits, indexes, TTL data |
| [Secret rotation](secret-rotation.md) | none (scheduled, or after a leak) | `JWT_ACCESS_SECRET`, `LOGIN_THROTTLE_KEY`, `WEBHOOK_SECRET_KEY` |

Game-day drills that were actually run, written up without blame: [drills/](drills/README.md).
