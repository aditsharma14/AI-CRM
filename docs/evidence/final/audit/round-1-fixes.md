# Audit round 1: fixes

One line per finding: finding → commit subject → test → evidence. Findings are in [round-1.md](round-1.md).

| Finding | Commit subject | Test (failed first, then passed) | Evidence |
|---|---|---|---|
| R1-01 | fix(agent): the confirm card shows the full proposed write (R1-01) | [agent.test.js](../../../../backend/tests/agent.test.js) "the card shows everything that will be written (audit R1-01)" and the `ProposalCard` tests in [AgentParts.test.jsx](../../../../frontend/src/features/chat/AgentParts.test.jsx) | 3 backend tests failed before the change, 33 pass after |
| R1-02 | fix(compose): loopback-only ports and no published JWT secret (R1-02) | [config-secrets.test.js](../../../../backend/tests/config-secrets.test.js) "JWT_ACCESS_SECRET outside production and outside tests (audit R1-02)" and "the compose files (audit R1-02)" | 6 tests failed before the change, 38 pass after |
