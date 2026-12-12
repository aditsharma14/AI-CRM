# ADR 0027: Lead scoring: a JSON model, a derived field, and no per-org serving yet

**Status:** Accepted · **Date:** 2026-12-12

## Context

`leadsService` promised an AI rescore that never existed ([CLAUDE.md](../../CLAUDE.md) §9, now closed). A win probability per lead
needs: features that exist when the lead is scored (not the outcome), a model that can be loaded without running
untrusted code, a place to keep the answer that does not create events or loops, and honesty about what the training
data is. There is no real won/lost history to train on yet.

## Decision

- **v1 is one global logistic regression, trained on a synthetic generator** (`AI/scoring/synthetic.py::generate`),
  calibrated with isotonic regression on a later time slice, evaluated on the newest slice
  (`AI/scoring/train.py::fit`). `AI/notebooks/03_scoring.ipynb` reports AUC and Brier against a hand-written rule
  baseline, a calibration table, the reasons for one lead, and what leaking outcome columns would look like. The numbers
  show the pipeline recovers a known signal; they say nothing about real buyers.
- **Per-org history is evaluated in the notebook only and is not served.** Whether an org's own won/lost data beats the
  global model (it improves Brier, not AUC, on the synthetic orgs) is reported there; a per-org model would need a
  versioned artifact per org, a retraining job and a privacy review, and none is built.
- **No leakage.** The feature list (`AI/app/scoring/features.py::FEATURES`) is counts, ages and buckets known at scoring
  time; status, stage, closedAt and converted are named in `FORBIDDEN`, the request model rejects unknown fields
  (`AI/app/scoring/features.py::ScoreFeatures`), the loader refuses a model that uses one
  (`AI/app/scoring/model.py::load_model`), and Express builds the features itself
  (`backend/src/services/leadScoreService.js::featuresFor`). No name, email, phone or free text; the free-text source is
  bucketed (`::sourceBucket`).
- **A JSON artifact, not a pickle.** `AI/app/scoring/models/lead-score-v1.json` holds coefficients, intercept,
  calibration knots, the feature spec, a version and a sha256 over the rest
  (`AI/scoring/train.py::export`). FastAPI evaluates it in plain Python and refuses to load on a checksum mismatch
  (`POST /v1/score`, 503 `MODEL_UNAVAILABLE` then). Training is seeded, so a test retrains and compares the checksum.
- **Scoring is a worker job.** A lead create or update queues one debounced job per lead
  (`backend/src/services/leadScoreService.js::enqueueScore`: writes inside `SCORE_DEBOUNCE_MS` share it); the worker
  claims and runs it (`::runScoreJob`) beside the brief and index jobs; a batch re-queues leads not scored within
  `SCORE_BATCH_INTERVAL_MS` (`::scoreStaleLeads`, also `backend/scripts/rescore-leads.js`).
- **The score is a derived field, an exception to the write rules.** `Lead.prediction` (probability, top reasons, model
  version, time) is written by the worker only (request schemas drop it) with `timestamps: false`: no `version` bump, no
  `updatedAt`, no audit entry, no outbox event (so no webhook), no search-index job and no new score job. Without that
  last one scoring would re-queue itself forever; without the first ones every score would look like an edit to
  integrations and to the audit trail. [conventions](../conventions.md#derived-fields-the-leads-prediction) lists it beside
  `DealStageTotal`.
- **The UI** shows a chip (hot from 66%, warm from 33%) and the reasons on the lead's page.

## Alternatives rejected

- **A pickle or ONNX file.** Unpickling runs code; ONNX needs a runtime for eleven coefficients.
- **A feature for the lead's status.** It would make the model look excellent and be useless.
- **Scoring on read.** Adds a network hop to every list; a stored score can be filtered and shown offline.
- **Treating the score write as a lead update.** Webhooks and audit would fire on every re-score, and it would loop.

## Consequences

The score is advice with reasons, never a gate. The synthetic generator is an assumption: replacing it with real
outcomes is the next step and needs a decision about per-org models. Activity or note changes do not queue a score
(the batch picks them up), which is the price of keeping one write path.

## Proof

- `backend/tests/lead-score.test.js::"stores the score and reasons on the lead as a derived field: no version, no log, no event, no job"`
- `backend/tests/lead-score.test.js::"never include anything the outcome writes: changing the status changes no feature"`
- `backend/tests/lead-score.test.js::"a burst of edits shares the one waiting job"`
- `backend/tests/lead-score.test.js::"a request cannot write the prediction itself"`
- `backend/tests/lead-score.test.js::"sends exactly the feature fields and nothing else"`
- `AI/tests/test_scoring.py::"test_no_feature_is_something_only_the_outcome_writes"`
- `AI/tests/test_scoring.py::"test_a_tampered_artifact_is_refused_and_turns_the_endpoint_off"`
- `AI/tests/test_scoring.py::"test_retraining_reproduces_the_committed_artifact"`
- `AI/tests/test_scoring.py::"test_the_scoring_notebook_runs_offline_and_its_claims_hold"`
