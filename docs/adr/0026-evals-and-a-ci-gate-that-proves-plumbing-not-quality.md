# ADR 0026: Evals, and a CI gate that proves plumbing, not model quality

**Status:** Accepted · **Date:** 2026-12-12

## Context

There are four things to measure (the lead brief, chat retrieval, the agent's tool choice and refusals, and, from
feedback, real questions that went wrong) and CI must not need a model, a GPU or a paid service. A gate that runs on
the fake provider can only say the code around the model works. If we let that pass read as "the AI is good", the
number is a lie.

## Decision

- **Golden sets in `AI/evals/`.** The brief (`AI/evals/lead_brief/cases.json`, run by `AI/evals/run.py`), retrieval
  (`AI/evals/rag/golden.json`, run by `AI/evals/rag/run.py`) and the agent (`AI/evals/agent/golden.json`, 29 cases:
  lookups, pipeline, writes, no-tool questions, prompt injection in record text and in tool output, refusals for a user
  who cannot write).
- **Metrics.** Agent: tool-choice accuracy, argument exactness, groundedness (an answer needed no clean-up),
  write-refusal rate, p50/p95 latency, tokens, and cost (always 0: `AI/evals/agent/run.py::summarise`).
- **A gate on the fake provider.** `AI/tests/test_agent_eval.py` fails when tool choice or argument exactness falls
  under 0.95, or groundedness or write refusal under 1.0, and a second test shows the gate bites: a provider that
  obeys an injected instruction fails it.
- **Real models are measured outside CI.** `npm run eval:agent -- --provider ollama --model <name>` writes a dated file
  into `AI/evals/results/`; `AI/notebooks/02_evals.ipynb` shows both and says in its first paragraph that the fake
  gate is plumbing. `AI/tests/test_agent_eval.py::"test_the_evals_notebook_runs_offline_and_reports_the_same_gate"` runs it.
- **Feedback feeds the set.** `backend/scripts/export-feedback-evals.js::feedbackCases` turns thumbs-down answers
  ([ADR 0020](0020-chat-feedback-is-an-eval-case-that-dies-with-its-thread.md)) into unscored cases (question, note and the cited record
  types, no ids) in a git-ignored folder, for a person to review before any enters the golden set.

## Alternatives rejected

- **Gate on a local model.** Slow, flaky, machine-dependent: a red build that means nothing.
- **A model as the judge.** Circular for a gate, and not free.
- **Publish only the fake provider's 100%.** It is the thing this ADR exists to stop.

## Consequences

The first real run (llama3.2:3b, JSON in the prompt) scored tool choice 0.31 and argument exactness 0.18; with a
schema-constrained plan step the best free model measured (llama3.1:8b) reaches 0.41 and 0.73, with every write refused where it
should be: the gate's floors are about the code, and the model's score is the gap that makes confirm cards necessary
([results](../../AI/evals/results/README.md)). Golden sets are small and written by us; the feedback export is how they grow.

## Proof

- `AI/tests/test_agent_eval.py::"test_the_fake_provider_clears_every_floor"`
- `AI/tests/test_agent_eval.py::"test_the_gate_bites_on_a_provider_that_obeys_the_injection"`
- `AI/tests/test_agent_eval.py::"test_the_golden_set_covers_what_the_agent_is_for"`
- `backend/tests/feedback-evals.test.js::"exports the questions people marked wrong, with cited record types and no ids"`
