# Audit round 1: fixes

One line per finding: finding → commit subject → test → evidence. Findings are in [round-1.md](round-1.md).

| Finding | Commit subject | Test (failed first, then passed) | Evidence |
|---|---|---|---|
| R1-01 | fix(agent): the confirm card shows the full proposed write (R1-01) | [agent.test.js](../../../../backend/tests/agent.test.js) "the card shows everything that will be written (audit R1-01)" and the `ProposalCard` tests in [AgentParts.test.jsx](../../../../frontend/src/features/chat/AgentParts.test.jsx) | 3 backend tests failed before the change, 33 pass after |
| R1-02 | fix(compose): loopback-only ports and no published JWT secret (R1-02) | [config-secrets.test.js](../../../../backend/tests/config-secrets.test.js) "JWT_ACCESS_SECRET outside production and outside tests (audit R1-02)" and "the compose files (audit R1-02)" | 6 tests failed before the change, 38 pass after |
| R1-01 (follow-up) | fix(agent): contracts and the demo carry the proposal details (R1-01) | [api-contract.test.js](../../../../backend/tests/api-contract.test.js) "the real chat stream matches contracts/chat-stream.json", [contract.test.js](../../../../frontend/src/demo/contract.test.js) | the full backend run after R1-03 showed 3 contract failures; fixed in contracts/ and the demo, 80 and 121 pass |
| R1-03 | fix(leads): only convert sets "converted", and a converted lead cannot go back (R1-03) | [lead-convert.test.js](../../../../backend/tests/lead-convert.test.js) "\"converted\" is set by convert and by nothing else (audit R1-03)", [LeadsPage.converted.test.jsx](../../../../frontend/src/features/leads/LeadsPage.converted.test.jsx), a parity row in [parity.test.js](../../../../frontend/src/schemas/parity.test.js) | 5 backend tests failed before the change (the 10-parallel-convert test already passed), 17 pass after; 2 frontend tests failed first |
