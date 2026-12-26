# CI failures on `main`, with causes (plan 80, stage 5, T2)

30 failed runs of the `CI` workflow among the last 150 on `main` (2026-12-09 to 2026-12-26). The prompt counted 21 of the last 60 at
726ac0f; the table has those and the 3 since (a997a21, 6650b6a, 8431760) and the older ones. Causes are from each run's job log
(`gh run view <run> --log-failed`). "Fixed by" is the commit that made the failing job pass. A rerun, a longer timeout or a retry was
used for none of them. Two causes were found in this stage and are fixed in its commits; one is open.

| Run | Commit | Job | Cause | Fixed by |
|---|---|---|---|---|
| 51930681283 (Pages workflow) | 7d0a31e | demo-e2e | The search palette became a lazy chunk and the touch-target spec checked it before it appeared | the next commit (the chunk is warmed with the overlays; the spec waits for the dialog) |
| 51895229114 | 679f765 | frontend | Entry chunk 9731 bytes gzip, 3 over the 9728 budget (the stage 5 retry code) | 2e448ff, then 7d0a31e (7678 bytes) |
| 51839345180 | 8431760 | visual | Screenshots changed on purpose (Owner column, Email this lead); baselines are Linux-only | 2788979 (baselines from `visual-baselines.yml`) |
| 51830049622 | a997a21 | frontend | Entry chunk 9.6 kB gzip over the 9.5 budget (stage 3 retry code) | 65e2875 |
| 51783849147 | 6650b6a | frontend | Entry chunk 9.9 kB over 9.5 (stale-save hook in the entry) | 874851d |
| 51017474317 | fba37f3 | backend | Idempotency property test read before its unique index existed: `MongoNetworkTimeoutError` | 726ac0f |
| 51010558303 | eed0892 | observability | Smoke counted sampled traces before the count settled ("5 of 400") | 85da53d |
| 51010046809 | b06bf85 | backend | Chaos step-down test: the step-down lasted 5 s, a slow election on a loaded runner let the same node win again, so "a new primary" was false (the product was not involved) | stage 5: the step-down now lasts 60 s (`backend/tests/chaos/stepdown.test.js`) |
| 51005989136 | 2786968 | docker | Over-long header was nginx's internal 494, not the JSON envelope; `jq` could not parse it | d2818dd |
| 50824973645 | 229a9c1 | repo | Badge test read a coverage table that was not saved yet | f1d23fe |
| 50819281210 | b3df7ca | prod-overlay | Compose refused a duplicated `security_opt` | fa8d1f5 |
| 50775835471 | 0bf5cfc | repo | Mutation-floor test: `leads` fell below its floor | 9e2c4c2 |
| 50536703051 | 07c7b51 | docker | Mail smoke: nginx resolves the api once, so after a recreate it talked to the old address | 6e2390b |
| 50508229886 | 5d3587c | repo | `docs:check`: an ignore rule (`*.log`) hid files the docs cite | bb00c64 |
| 50490543954 | b666e19 | repo | `docs:check`: an ignore rule (`.env.*`) hid `deploy/.env.production.example` | 508135c |
| 49074779094 | 5a056cc | observability | Default sampler became 0.1; the smoke expected every trace | d4ee57a |
| 49074779094 | 5a056cc | e2e | `pipeline-board.spec.js` keyboard drag: "Gamma is over Closed Won" never appeared once. Passed on the next run with no change to it. Not reproduced in 8 runs under CPU load ([evidence](../evidence/plan80/board-keyboard-load.txt)); the cause is **not proven**. Stage 6: a burst of arrow presses inside one task lost presses 10 of 10 times ([before](../evidence/plan80/board-fastkeys-before.txt)) because the target column was worked out from a rectangle that only updates after a render; the board now keeps the chosen column ([after](../evidence/plan80/board-fastkeys-after.txt), 10 of 10). Real key events never lost one (10 runs, also with the CPU 6x slower), so this is a real weakness and **may** be this flake; it is not shown to be. 300 of 300 passes in 50 repeats of the spec ([x50](../evidence/plan80/x50c-exit.txt)): **not found again**, not "fixed". No retry or timeout added | open, watched |
| 48997291041 | 6e0a10c | visual | Screenshots changed on purpose (win-chance chip) | 75ec74f |
| 48864233687 | 3d482e6 | backend | `src/services` line coverage 95.95% under the 98.65% floor | 67a7e02 (tests, floor unchanged) |
| 48864233687 | 3d482e6 | observability, docker | Docker Hub token endpoint answered 504 while pulling `prom/prometheus`; external, passed on the next run | none needed (external) |
| 48840923393 | 9e44511 | observability | Collector 0.116.0 binary would not exec on the runner | d656b24 |
| 48840549603 | 22e1544 | observability | Same collector image | d656b24 |
| 48839829767 | bbc2280 | backend | Telemetry metrics test used a fixed port; a 30 s timeout | 9e44511 |
| 48839017799 | 5270bd3 | repo | Collector config validate step: the image would not start (exit 255) | bbc2280 (step removed; the observability job checks it for real) |
| 48838210007 | dd1182d | repo | `promtool` alert test: test data did not match the 5%-budget SLOs, a blip paged | 5270bd3 |
| 48646486363 | e719c6b | visual | No baseline for the new chat page | 860390c |
| 48640591739 | 0c2ad3e | visual | Same | 860390c |
| 48598743881 | 8ef1493 | backend | `ai-brief.test.js` leak check looked for the substring `98200`, which a generated ObjectId can contain (its counter): a flaky check, not a leak ([proof](../evidence/plan80/ai-brief-leak-check.txt)) | stage 5: it looks for the whole phone number |
| 48340810547 | 5edbc2d | visual | Board shot taken before the columns drew; no Linux baseline | 1d229fe |
| 48338835841 | d0ca14a | visual | Same | 1d229fe |
| 48337223281 | b06d062 | visual | Same | 1d229fe |
| 48334345160 | 23c9bf6 | visual | Same | 1d229fe |
| 48332417347 | 9ef54aa | e2e, visual | The win-rate spec clicked a list row, but the board is the default from md; no board baseline | 23c9bf6 (list view), 1d229fe |
| 48281547780 | 57b08b4 | docker | `docker compose port` printed an unusable address in the smoke | 581efad |

Summary: 30 runs with 31 causes (two runs had two); 27 had a cause already fixed by a later commit (screenshots and bundle budgets doing their job, CI configuration, images, test set-up), 2 had a flaky test that this stage fixed (the step-down test and the leak check), 1 was external (Docker Hub 504), and 1 is open (the board keyboard test, one occurrence).
`member-power-race.test.js` (T3): the two failures were 10 s MongoDB start failures from overlapping Vitest runs on one machine; it
passed 5 of 5 more times with 8 busy processes alongside ([evidence](../evidence/plan80/member-power-race-load.txt)).
