# Eval results

One file per run: `<date>-<provider>-<model>.md`, written by `npm run eval -- --provider ollama`.
The fake provider's run is not stored (CI runs it on every push: `AI/tests/test_evals.py`).
- `<date>-agent-<provider>-<model>.md`: the agent eval (`npm run eval:agent -- --provider ollama`).
