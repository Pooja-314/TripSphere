# CI/CD

```mermaid
flowchart LR
  PR[Push / PR to main or develop] --> L[lint & format<br/>tsc · prettier · ruff · compose config]
  PR --> PY[pytest + HTTPX<br/>real PostgreSQL]
  PR --> API[API suites<br/>migrate · drift check · build ·<br/>concurrency & incidents · auth/booking/roles/contract]
  PR --> WEB[web RTL tests + next build]
  PR --> SEC[security: gitleaks · npm audit · pip-audit · Trivy → SARIF]
  L --> D[docker build api/web/search<br/>+ smoke run]
  API & WEB & PY --> E2E[Playwright e2e<br/>full stack + worker]
  TAG[git tag vX.Y.Z] --> REL[release.yml]
  REL --> V[reuse ci.yml]
  V --> GATE{{environment: production<br/>required reviewers}}
  GATE -->|approved| PUB[build & push images to GHCR]
  PUB --> GHR[GitHub Release notes]
```

## Workflows

| File | Trigger | Jobs |
|---|---|---|
| `.github/workflows/ci.yml` | push/PR to `main`/`develop`, manual, `workflow_call` | `lint`, `python`, `api`, `web`, `e2e`, `security`, `docker` (matrix) |
| `.github/workflows/codeql.yml` | push/PR to `main`, weekly | CodeQL for JS/TS and Python |
| `.github/workflows/release.yml` | tag `v*.*.*` | re-runs CI, waits for **production environment approval**, pushes images to GHCR, publishes release notes |
| `.github/dependabot.yml` | weekly/monthly | npm, pip, actions, docker updates |

All jobs use GitHub-hosted runners and GHCR, which are free for public repositories (no billing account needed).

Workflow files were validated locally with `@action-validator/cli` (schema) and `docker compose config`. **They have not yet run on GitHub** because the push was blocked in this environment.

## Git collaboration model
- `main` = releasable; `develop` = integration; short-lived `feature/*` branches merged with `--no-ff` (visible in `git log --graph`).
- Conventional commits: `feat(scope)`, `fix`, `test`, `docs`, `build`, `ci`, `chore`.
- Release tags: `v1.0.0` (annotated) on `main`.
- `CODEOWNERS` requires owner review for `prisma/` and the reservation engine; PR template asks for concurrency-suite and OpenAPI checks.

## Recommended branch protection (to configure in GitHub → Settings → Branches)
These are recommendations; repository settings were **not** changed from this environment.

| Rule | `main` | `develop` |
|---|---|---|
| Require pull request + 1 approval | ✔ | ✔ |
| Require review from Code Owners | ✔ | — |
| Required status checks | lint, python, api, web, e2e, security, docker | lint, api, web |
| Require branches up to date | ✔ | ✔ |
| Require linear history / no force push / no deletion | ✔ | ✔ |
| Require signed commits | recommended | optional |

Create an environment named `production` with required reviewers to activate the release approval gate.
