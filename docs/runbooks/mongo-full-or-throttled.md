# MongoDB full or throttled

**Shows as:** every route slower, writes failing with 500 `INTERNAL_ERROR` (log lines mentioning `quota`, `disk` or
`NoSpaceLeft`), the rate limiter logging `rate_limit_fail_open`, workers' ticks failing, or `TargetDown` for mongo.

1. **Which limit?** Self-hosted: the disk (`docker compose exec mongo df -h /data/db`) or memory. Atlas free tier (M0): 512 MB
   storage, about 100 operations a second and 500 connections ([m0-sizing.md](../../bench/m0-sizing.md)); a write past the
   storage limit fails, and a throttled cluster slows instead of failing.
2. **What is big?** `db.stats()` and `db.<collection>.stats()`. The usual suspects, all bounded by TTL indexes: the audit log
   and notifications, the outbox (`expireAt` after relay), rate-limit counters, idempotency records, AI cache and jobs.
   If a TTL collection is huge, check that the TTL monitor is running (`db.serverStatus().metrics.ttl`) and that indexes exist
   (`node scripts/sync-indexes.js`, a dry run).
3. **Make room.** Purge what is safe and rebuilt: finished import files, dead webhook deliveries
   ([dead letters](webhook-dead-letters.md)), expired idempotency keys. Never delete CRM data to make room.
4. **Throttled.** Fewer workers (`--scale worker=1`), a lower `RATE_LIMIT_MAX`, and the limiter's batching already keeps its
   counting to about one write per tenth of the limit. See [capacity.md](../capacity.md) for what a tier holds.
5. **Resize.** Move to a bigger tier or add disk. Back up first: [backup and restore](../backup.md).

**Over when:** writes succeed again, p95 is back under budget, and the free space or quota has a margin of at least 20%.
