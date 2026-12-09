# Architecture decision records

One file per decision already in the code, in the form [template](template.md): context, decision, alternatives rejected,
consequences, proof. They were written on 2026-12-10 from the code and its tests: the alternatives are the ones the
code's constraints rule out, not a transcript of the original discussions. A new decision gets the next number in the
commit that makes it; a reversed one is marked **Superseded by** and kept.

Every ADR cites code as `` `file::symbol` `` and its proof as `` `test-file::"title"` ``. `npm run docs:check` fails when
a cited file, symbol or test title no longer exists, when an ADR lacks a section, and when an ADR is missing from the
table below ([checker](../../scripts/ci/check-doc-links.mjs)).

| # | Decision | Area |
|---|---|---|
