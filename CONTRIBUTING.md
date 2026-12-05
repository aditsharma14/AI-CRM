# Contributing

How to set up, what the checks are, and how to shape and push commits. Project rules and architecture are in
[CLAUDE.md](CLAUDE.md); the detail behind them (typing, tests, e2e) is in [docs/conventions.md](docs/conventions.md).

## Setup

```sh
npm install                 # repo root: Prettier, husky (installs the pre-commit hook), lint-staged
npm install --prefix backend
npm install --prefix frontend
python -m venv AI/.venv     # then, with that venv's pip:
AI/.venv/Scripts/pip install -r AI/requirements.txt -r AI/requirements-dev.txt   # bin/pip on macOS/Linux
```

The backend needs MongoDB as a replica set (lead conversion runs in a transaction); see CLAUDE.md §6.

## Checks

| Command (repo root) | What it runs |
|---|---|
| `npm run lint` | ESLint in `backend/` and `frontend/` (zero warnings allowed), ruff in `AI/` |
| `npm run typecheck` | `tsc --checkJs` in both packages |
| `npm run format:check` | Prettier, plus `ruff format --check` |
| `npm run format` | Prettier and ruff format, writing |

Tests run per package: `npm test` in `backend/` and `frontend/`, and `npm run e2e` in `frontend/`.

**The pre-commit hook is the local gate.** It runs on staged files only and blocks the commit on any failure: ESLint
(`--fix`, zero warnings) and the package's typecheck for JS, ruff check and format for Python, and Prettier for
everything it knows. Don't bypass it with `--no-verify`; fix what it reports. CI runs the same checks plus the tests.

## Workflow

Work happens on `main`: commit and push directly, no branches or pull requests (Dependabot's are the one exception, below).

**Before every push**, all of these must pass locally:

1. `npm run lint`, `npm run typecheck` and `npm run format:check` (repo root);
2. every affected test suite: `npm test` in `backend/` and/or `frontend/`, `npm run e2e` in `frontend/` for UI or API
   flow changes, `pytest` in `AI/`.

**After the push**, CI runs on `main` ([docs/ci.md](docs/ci.md)). A red `main` is fixed forward immediately, before
any other work: push the fix, don't revert history. Force pushes stay blocked and history stays linear (`git pull
--rebase`, no merge commits).

### Dependabot

Dependabot keeps opening pull requests. It is the only source of PRs on this repo and is exempt from "work happens on
`main`" and from the pre-push local checks (CI is its check).

- The owner merges a Dependabot PR with **Rebase and merge** only after all 6 CI jobs (`repo`, `ai`, `backend`,
  `frontend`, `e2e`, `docker`) are green. If it's behind `main`, comment `@dependabot rebase` (never "Update branch",
  which makes a merge commit).
- The ruleset still requires a PR and the 6 checks for everyone except the repository admin, who has an "always" bypass
  for direct pushes; force pushes and deletion stay blocked and history stays linear.
- [.github/pull_request_template.md](.github/pull_request_template.md) stays: Dependabot PRs use it.

## Commits

[Conventional Commits](https://www.conventionalcommits.org/): `type(scope): summary`, imperative, lower case, no full
stop, under about 80 characters. Types: `feat`, `fix`, `refactor`, `test`, `docs`, `style`, `chore`, `ci`.

- **One logical change per commit.** A refactor doesn't change behaviour; a fix comes with the test that failed
  before it.
- The body says why, not what the diff already shows.
- Mechanical commits (formatting, import sorting) stay separate and go into
  [.git-blame-ignore-revs](.git-blame-ignore-revs). Enable it once per clone:
  `git config blame.ignoreRevsFile .git-blame-ignore-revs`.

## History

Pull requests were required from #29 until the switch to direct pushes (Dependabot's still are); older changes are cited by PR number (`#70`),
newer ones by a short commit subject, never by commit id. A bug you find along the way goes into
[docs/known-issues.md](docs/known-issues.md), not into the commit.
