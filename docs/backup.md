# Backup and restore

MongoDB is the only store that cannot be rebuilt. (Qdrant is rebuilt from it by the search-index jobs; the AI service
keeps nothing else.) The free Atlas tier (M0) has **no backups**, so the script below is the backup.

```bash
# a dump of one database (the URI names it): the connection string is read from the environment only
BACKUP_MONGO_URI='mongodb+srv://…/nimbus' node backend/scripts/backup.js dump --out ./backup-2026-12-13

# a restore goes into a SCRATCH database, never over the source by accident
RESTORE_MONGO_URI='mongodb://127.0.0.1:27017/' node backend/scripts/backup.js restore \
  --from ./backup-2026-12-13 --source-db nimbus --to-db nimbus_restored
```

- **The URI never appears in a command line, a log or `ps`.** It is written to a temporary `0600` file that only the tool
  reads and is deleted when the tool exits; the script prints the host only, and scrubs the user and password from anything a
  tool prints. The tools are MongoDB's [Database Tools](https://www.mongodb.com/docs/database-tools/) (`mongodump`,
  `mongorestore`; point `MONGO_TOOLS_DIR` at their folder if they are not on the PATH).
- **A restore refuses a database that already has data** unless `--force`, which drops it first. Restoring to production is
  therefore two deliberate steps: restore to a scratch database, check it, then switch the api's `MONGO_URI` to it (or copy
  collections over), never an in-place overwrite by default.
- **Proof:** [backup.test.js](../backend/tests/backup.test.js) tests the refusal on every run (no tools needed), and, where the
  tools are installed, a real round trip: 250 leads and 40 deals dumped and restored into a scratch database with the same
  counts, a sample record equal, the indexes back, the source untouched, and the second restore refused. That round trip runs in
  the weekly workflow ([weekly.yml](../.github/workflows/weekly.yml)) and locally.

## On the production VM

The VM uses [deploy/backup.sh](../deploy/backup.sh) instead of the script above: it dumps inside the Mongo container as the least-privilege `nimbus_backup` user and streams a gzipped archive straight to an OCI Object Storage bucket (off the VM), weekly by a systemd timer. [deploy/restore-drill.sh](../deploy/restore-drill.sh) restores an archive into a scratch database next to the live one and compares every collection's count. A real run of both against the booted production overlay is saved in [backup-restore-drill.txt](evidence/docker/backup-restore-drill.txt). Setup: [deploy.md](deploy.md#6-backups-off-the-vm).

## What it guarantees

| | |
|---|---|
| **RPO** (data you can lose) | The time since the last dump. There is no continuous backup: run the dump daily (a scheduled job on any machine with the tools and network access to the database) for an RPO of 24 hours, hourly for 1 hour. A dump is a logical copy, taken while the system runs; it is consistent per collection, not across collections, so a write that spans two collections (a deal and its stage counter) can be caught between the two. After a restore, run `node backend/scripts/reconcile-stage-totals.js --apply` ([the counters](conventions.md#derived-counters-dealstagetotal)) and `node backend/scripts/sync-indexes.js`. |
| **RTO** (time to be back) | Measured in the drill on the bench dataset: see the table below. It grows with the data: the restore is a bulk insert plus index builds. |

### Measured restore time

Local, MongoDB 7.0.24 replica set, the bench seed (`BENCH_DEALS=20000`, 500 users, the leads, contacts and companies it creates):

| Step | Time | Size |
|---|---|---|
| `dump` (214,263 documents, 28 collections) | 0.8 s | 54 MB on disk |
| `restore` into a scratch database (same documents, indexes rebuilt) | 10.9 s | |

On this data the restore took 11 seconds, so the RTO is dominated by deciding to restore, not by the restore. It scales
roughly with the document count and the index builds: a hundred times the data is about twenty minutes. The dump ran against
a database that was being written to (the benches), and the restored copy held exactly what the dump had: 214,263 documents.

## What is not covered

- **Point-in-time recovery** (restore to 14:03 yesterday): needs the oplog or a managed tier with continuous backup. Not
  available on M0 and not claimed.
- **The backup's own storage:** the script writes a folder. Where it goes (an encrypted bucket, another machine) and who can
  read it is the operator's decision; a dump holds every tenant's data and the sealed webhook secrets, so it needs the
  same care as the database. The sealed secrets open only with `WEBHOOK_SECRET_KEY` (and `_PREVIOUS`): back that up
  separately, or every endpoint's secret must be rotated after a restore ([secret rotation](runbooks/secret-rotation.md)).
- **Restore drills:** a backup nobody has restored is a hope. The weekly workflow restores a fresh dump of a seeded database
  and checks it; do the same with a real dump before relying on it.
