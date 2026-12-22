# Nimbus CRM

**[Live demo](https://aditsharma14.github.io/AI-CRM/login)**: sign in as a Sales Manager or a Member with one click.

[![Live demo](https://img.shields.io/badge/live%20demo-GitHub%20Pages-2ea44f)](https://aditsharma14.github.io/AI-CRM/login)
[![Pages](https://github.com/aditsharma14/AI-CRM/actions/workflows/pages.yml/badge.svg?branch=main)](https://github.com/aditsharma14/AI-CRM/actions/workflows/pages.yml)
[![CI](https://github.com/aditsharma14/AI-CRM/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/aditsharma14/AI-CRM/actions/workflows/ci.yml)
[![Line coverage: backend services](https://img.shields.io/badge/lines%20(services)-99.56%25-brightgreen)](docs/ci.md#coverage)
[![Branch coverage: backend services](https://img.shields.io/badge/branches%20(services)-89.53%25-green)](docs/ci.md#coverage)

A multi-tenant sales CRM: leads, contacts, companies, a deals pipeline, tasks, calendar, and org and role management,
backed by an Express API. Everything runs at zero cost: no paid API anywhere.

**What it does**

- **CRM core:** leads (with a convert-to-deal that is one transaction), deals on a configurable pipeline (board with
  per-stage totals), contacts, companies, notes, activities, a dashboard and reports; CSV import and a streamed export.
- **Multi-tenancy and roles:** every query is scoped by the organisation from the signed token; four roles
  (owner, admin, manager, member), "own records only" for members, and rules for who may re-role or remove whom
  ([CLAUDE.md §4–5](CLAUDE.md#4-tenancy)). A removed member's token is refused at once ([ADR 0036](docs/adr/0036-removing-a-member-revokes-their-token-at-once-and-the-trail-keeps-their-name.md)).
- **Audit trail:** every CRM and admin write is logged in the same transaction as the write.
- **Webhooks:** signed outgoing events through a transactional outbox and a relay with retries and backoff, behind an SSRF guard
  ([ADR 0022](docs/adr/0022-transactional-outbox-and-the-webhook-relay.md), [ADR 0023](docs/adr/0023-webhook-signing-secrets-and-the-ssrf-guard.md)).
- **AI, three features** ([docs/ai.md](docs/ai.md)): the **lead brief** (a summary, a next step and a draft follow-up written from the
  lead's history, each claim citing its sources); the **chat** (`/chat`, streamed, answers from the org's own notes through a vector
  search that is always filtered by org; with the agent on it can use tools, and every write waits for a confirm card);
  and a **lead win-probability score** (a small JSON model trained on synthetic data). Providers: a deterministic fake by default,
  Groq's free tier, or a local Ollama model; embeddings and reranking run locally.
- **Email** through a port (verification, password reset and invites by mail), proven against Mailpit; no real provider is connected.
- **Operations:** a seeded demo mode, tracing and metrics (opt-in), SLO alerts and dashboards, backups with a restore drill,
  runbooks and game-day drills ([docs/runbooks/](docs/runbooks/README.md)).

## Status, honestly

- **Not deployed.** There is no hosted backend; the full stack runs in Docker Compose, and the public demo answers the API in your
  browser. The production overlay, Caddy file and VM runbook exist and are checked in CI, but the owner has not run them on a server
  ([docs/deploy.md](docs/deploy.md), [docs/OWNER-TASKS.md](docs/OWNER-TASKS.md)).
- **No real users yet.** Nothing here has met traffic or data it did not generate itself.
- **Model quality is measured on small, synthetic sets.** The agent picks the right tool in 0.655 of 29 cases on Groq's free model; the
  lead score is trained on a synthetic generator ([after.md](docs/quality/after.md#what-is-still-not-proven)).
- **Audited five times** (round 3 was run by the session that had built the code, so it was not a fresh context; the other four were). Round 5, the last, found one S1, two S2, two S3 and seven S4 and all of them are fixed or recorded; there is no round 6, so those fixes were not re-audited. The findings and fixes of
  each are in [docs/evidence/final/audit/](docs/evidence/final/audit/round-1.md).

## Quality at a glance

The full before-and-after table, with the saved output behind every number, is [docs/quality/after.md](docs/quality/after.md).
Backend, frontend and AI tests, an end-to-end suite of real browsers, property tests, a fuzz of the API, mutation testing with
per-file floors, type checking of every backend file, a 300-line limit per source file, and CI on every push (including an
ARM image build). The coverage badges above are the `services` row of the newest saved CI run ([docs/ci.md](docs/ci.md#coverage)).

## Start here

1. [CLAUDE.md §4–5](CLAUDE.md#4-tenancy): the architecture, tenancy and the role and ownership rules.
2. [bench/sde1-baseline.md](bench/sde1-baseline.md): the busiest reads at 100,000 leads, before and after, with query plans.
3. [docs/ai.md](docs/ai.md): the lead brief: grounding, prompt-injection defences and the eval results.
4. [docs/known-issues.md](docs/known-issues.md): what is still wrong or unfinished.

## How I built this

I designed this project and I own it: the architecture, the tenancy and permission rules, and the habit of measuring
before optimising. I built it with an AI coding assistant and say so plainly. I wrote the requirements and the rules it
works under ([the project brief](CLAUDE.md)), reviewed what it produced, and checked every change locally (lint, types, format,
docs and the affected test suites) before it went straight to `main`. CI runs on every push to `main`, and a red `main` is
fixed forward at once ([the workflow](CONTRIBUTING.md#workflow)). Pull requests were required until #29; today only
Dependabot opens them. The tests, the benchmarks and the list of known issues are there so that none of it has to be taken
on trust.

## The live demo

The demo is this repo's real React frontend, built with `VITE_DEMO=true` and served by GitHub Pages. A mock service
worker in your tab answers every `/api/v1` call from an in-memory copy of a seeded Pune sales team (INR deals in every
stage, 60 days of activity), following the API's rules: ownership, roles, the won/lost close, the dashboard numbers.
It is not the backend: nothing is stored or sent anywhere, a reload starts over, and signup, invites, password
reset and settings changes say they're not available in the demo. The AI brief works too, answered by the fake
provider's rules in your browser. Its responses are checked against the same
committed contract as the real API's ([contracts/api-shapes.json](contracts/api-shapes.json)), so the two can't drift
apart. The full stack, Express, MongoDB and all, runs locally with Docker:

```bash
docker compose up --build      # then open http://localhost:8080 and create an organization
```

### The hosted demo on a real server

A second kind of demo runs the full stack (Express, MongoDB, the worker) on a server started with `DEMO_MODE=true`
([ADR 0032](docs/adr/0032-a-seeded-demo-mode-read-only-where-it-matters-reset-every-night.md)). It holds two seeded
organisations with a year of synthetic data, resets itself every night at 03:00 India time, and its sign-in page has
"Try as Owner / Manager / Member" buttons. Changing passwords, members, settings and webhooks is switched off there, and the
limits are stricter. **URL: set by the owner after deploying** ([docs/OWNER-TASKS.md](docs/OWNER-TASKS.md)).

| Organisation | Role offered | Email | Password |
|---|---|---|---|
| Nimbus Demo Co (INR) | Owner, Manager, Member | `owner@`, `manager@`, `member@nimbus-demo.example.com` | set by the owner (the buttons fill it) |

Seed locally: set `DEMO_MODE=true` and the `DEMO_PASSWORD_*` names from [deploy/.env.production.example](deploy/.env.production.example),
then `node scripts/seed-demo.js` in `backend/`.

## Architecture

The services, wired together in [docker-compose.yml](docker-compose.yml):

| Service    | Path        | Stack                          | Port  |
|------------|-------------|---------------------------------|-------|
| `client`   | `frontend/` | React 19 + Vite + Tailwind      | 8080  |
| `api`      | `backend/`  | Node/Express + Mongoose         | 5000  |
| `worker`   | `backend/`  | Node (AI briefs, lead scores, webhook relay, imports; scale to N) | none |
| `ai`       | `AI/`       | Python FastAPI (brief, chat, agent, score) | internal only |
| `qdrant`   | —           | Qdrant (vector search, org-filtered) | internal only |
| `mongo`    | —           | MongoDB 7 (dev override only)   | 27017 (127.0.0.1, `docker-compose.override.yml`) |

The client always calls same-origin `/api/v1` — in dev, Vite proxies it to the `api`
container ([vite.config.js](frontend/vite.config.js)); in production, nginx reverse-proxies
it the same way ([nginx.conf](frontend/nginx.conf)). The `api` service queues each AI brief
as a job in MongoDB and a `worker` service runs it (`docker compose up --scale worker=N` for more), sending the `ai`
service only a minimal bundle; the `ai` service never touches MongoDB ([docs/ai.md](docs/ai.md#the-job-queue)).

## Getting started

### Docker (all services)

```bash
docker compose up --build
```

Then visit `http://localhost:8080`, register an organization, and open a lead. No `.env` is needed: compose sets
the development values itself, and the AI brief answers with the fake provider (no model, no key, no cost).

### Real AI (optional, free)

Install [Ollama](https://ollama.com/download), then:

```bash
ollama pull llama3.2:3b                  # 2 GB, runs on a laptop CPU
AI_PROVIDER=ollama docker compose up --build
```

The brief is then written by the local model; no lead data leaves your machine. On a CPU a brief takes a while
(the card says so). Measure it with `npm run eval -- --provider ollama` ([docs/ai.md](docs/ai.md#evals)).

Or use Groq's free tier for speed: `AI_PROVIDER=groq` with a free `GROQ_API_KEY` in `AI/.env`, and
`AI_FALLBACK_PROVIDER=ollama` so a rate limit or an outage falls back to the local model. The brief's minimal bundle then
leaves your machine (what and why: [docs/security.md](docs/security.md#hosted-model-data-flow-and-the-dpdp-act)).
Search for the chat can use two small local models with `AI_EMBEDDER=hf` and `RAG_RERANKER=hf-cross-encoder`
([ADR 0033](docs/adr/0033-real-ai-groq-with-an-ollama-fallback-and-local-hugging-face-models.md)).

### Traces, metrics and dashboards (optional)

```bash
OTEL_ENABLED=true GRAFANA_ADMIN_PASSWORD=<12+ characters> docker compose --profile observability up --build
```

Adds an OpenTelemetry collector, Jaeger, Prometheus and Grafana (`http://127.0.0.1:3000`, behind that password; three
dashboards and the SLO alerts are provisioned). Without the profile nothing changes, and tracing is off. Targets and alerts:
[docs/slo.md](docs/slo.md); what is and is not recorded: [ADR 0021](docs/adr/0021-telemetry-is-opt-in-allowlisted-and-internal.md).

### Running services individually

**Frontend**
```bash
cd frontend
npm install
npm run dev       # http://localhost:5173
```

**Backend**
```bash
cd backend
npm install
cp .env.example .env   # fill in secrets
npm run dev        # http://localhost:5000
npm run worker     # in a second terminal: runs queued AI briefs (needs AI_ENABLED=true and the AI service)
```

**AI service**
```bash
cd AI
python -m venv .venv
.venv/Scripts/activate     # Windows; use .venv/bin/activate on macOS/Linux
pip install -r requirements-dev.txt
cp .env.example .env       # the shared token; AI_PROVIDER=fake (default) or ollama
uvicorn app.main:app --reload --port 8000
pytest                     # the tests and the eval cases on the fake provider
```

**MongoDB** — the `mongo` container from docker-compose, or any replica set via `MONGO_URI`.

## Environment variables

- `backend/.env.example` — every variable the API reads: Mongo URI, JWT secret and TTLs, CORS
  origin, `TRUST_PROXY`, `EMAIL_ENABLED`, rate limits, log level, `GIT_COMMIT`.
- `AI/.env.example` — the shared `AI_INTERNAL_TOKEN` (also in `backend/.env` with `AI_ENABLED=true`), the provider
  (`fake`, `ollama` or `groq`), the fallback, the Ollama URL and model, the time limit. The one key is Groq's, and it is
  free (no card); nothing here is paid.
- The frontend needs none: it always calls same-origin `/api/v1`.

## Auth model

Short-lived JWT access tokens (never persisted) plus a long-lived refresh token, stored
hashed on the user record and shipped as an httpOnly cookie. Org membership and roles gate
admin actions (invites, renaming the org, etc.) — see
[backend/src/middleware/guards.js](backend/src/middleware/guards.js) and
[backend/src/utils/permissions.js](backend/src/utils/permissions.js).

## Deployment

There is no hosted backend. The full stack runs with `docker compose up --build` (above); CI builds and
smoke-tests that same stack on every push ([docs/ci.md](docs/ci.md)). The public demo is the frontend alone on
GitHub Pages, deployed by [pages.yml](.github/workflows/pages.yml) after a Playwright run against the exact build
it deploys.

## Project layout

```
frontend/   React app (routes, features, API client) — see frontend/src/App.jsx
backend/    Express API (routes, services, Mongoose models)
AI/         FastAPI service: the lead brief, the chat and agent, the lead score (prompts, validation, providers) and their evals
```
