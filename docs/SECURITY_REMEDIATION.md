# Security Remediation Report — Dependency Vulnerabilities (Dec 2026)

## Trigger
The GitHub Actions `Security scanning` job failed at `npm audit --omit=dev --audit-level=high`. Every other job (lint, FastAPI, API + concurrency, frontend, Playwright, Docker builds) was green.

## Original findings (`npm audit --json`, lockfile at commit `0c84f24`)

| Package | Installed | Severity | Advisory | Vulnerable range | Dependency path | Prod? |
|---|---|---|---|---|---|---|
| deepmerge-ts | 7.1.5 | high | GHSA-ggr8-5vv4-36mx — stack exhaustion on recursive object graphs | < 8.0.0 | `@tripsphere/api → prisma@6.19.3 → @prisma/config@6.19.3 → deepmerge-ts` | yes |
| effect | 3.21.0 | high | GHSA-7589-6fvf-x4pw — ReDoS in `Schema.TemplateLiteral` | ≤ 3.22.0 | `@tripsphere/api → prisma@6.19.3 → @prisma/config@6.19.3 → effect` | yes |
| @prisma/config | 6.19.3 | high | (via deepmerge-ts, effect) | ≥ 6.13.0-dev.1 | `prisma → @prisma/config` | yes |
| prisma | 6.19.3 | high | (via @prisma/config) | 6.13.0-dev.1 – 7.10.0 | direct dependency of `apps/api` | yes |
| zod | 3.25.76 | high | GHSA-mrhx-c7xc-m3w5 — memory exhaustion validating oversized constrained collections | < 4.6.6 | direct dependency of `apps/api` and `apps/web` | yes |
| tinypool | (vitest 3 dep) | critical | GHSA-5gmw-xhrv-c9v3, GHSA-85c8-ppgw-ccpr | < 2.1.2 | `vitest@3.2.7 → tinypool` | dev |
| vitest | 3.2.7 | critical | (via tinypool, @vitest/mocker) + GHSA-82fw-gwwq-j7x9 | 2.1.0 – < 4.1.11 | direct devDependency of both apps | dev |
| @vitest/mocker | (vitest 3 dep) | moderate | GHSA-82fw-gwwq-j7x9, GHSA-qxg6-89mg-rqv8 | < 4.1.12 | `vitest → @vitest/mocker` | dev |

Totals: **8** (2 critical, 5 high, 1 moderate) across all dependencies; **5 high** in production dependencies (the CI gate).

`npm audit fix` proposed `prisma@7.10.1`, a breaking major upgrade (new generator, config and client APIs). No `prisma` 6.x release ships patched `deepmerge-ts`/`effect`, but `@prisma/config` only needs compatible copies of those two libraries, so the vulnerability can be fixed without moving Prisma's major version.

## Changes

| Change | Where | Why it is safe |
|---|---|---|
| `overrides: { "deepmerge-ts": "8.0.2", "effect": "3.22.6" }` | root `package.json` | Both packages have exactly one consumer (`@prisma/config`). `effect` stays on major 3. `@prisma/config` was verified to load and evaluate `prisma.config.ts` (`Loaded Prisma config from prisma.config.ts`), `prisma generate` produces client 6.19.3, and `prisma migrate diff` reproduces the committed migration exactly (no schema drift). |
| `zod` `^3.25.76` → `^4.6.7` | `apps/api`, `apps/web` | Advisory range covers every 3.x release, so there is no patched 3.x. Code compiled without changes (Zod 4 keeps `.email()`, `.url()`, `.refine()`, `.strict()`, `.flatten()`); all validation tests (400/422 paths, client-side form errors) pass unchanged. |
| `vitest` `^3.2.7` → `^5.1.2` (dev) | `apps/api`, `apps/web` | Removes the critical `tinypool` and moderate `@vitest/mocker` findings. v5 is also the version `@testing-library/jest-dom@8` declares as its peer (v4 broke its matcher types). No test code or config changes were required. |
| Prisma remains **6.19.3** | `apps/api` | Schema, migrations, Rust-free client (`engineType = "client"` + `@prisma/adapter-pg`) and generated-client API are untouched. |

Lockfile note: npm 10.9 (bundled with Node 22) crashes resolving the vitest 5 peer graph from the old lockfile (`Cannot read properties of null (reading 'edgesOut')`). The lockfile was therefore updated once with npm 11 (`npm install` + `npm update deepmerge-ts effect`). A clean `npm ci` with npm 10.9 installs it correctly, which is what CI runs.

## Workflow changes (`.github/workflows/ci.yml`, `codeql.yml`)
- npm audit, pip-audit and Trivy each run with `if: ${{ !cancelled() }}`: a failing scanner no longer prevents the others from running, and any failing scanner still fails the job.
- `npm audit` no longer runs `npm ci` first (it reads `package-lock.json`), so an install error can't be mistaken for an audit failure.
- SARIF upload runs only when the file exists: `if: always() && hashFiles('trivy.sarif') != ''`.
- `aquasecurity/trivy-action@v0.36.0` reviewed: the tag exists upstream (`git ls-remote`); kept.
- `github/codeql-action/*` upgraded `@v3` → `@v4` (SARIF upload and the CodeQL workflow) because v3 is being retired. No other workflow changes.
- Trivy keeps `exit-code: '0'` as before: its findings go to the Security tab, while gitleaks, npm audit and pip-audit gate the build. No finding is ignored or filtered beyond the existing `ignore-unfixed`.

## Results after remediation (this environment, 18 Dec 2026)

| Check | Result |
|---|---|
| `npm ci` (npm 10.9) | OK — 369 packages |
| `npm audit --omit=dev --audit-level=high` | **found 0 vulnerabilities** (exit 0) |
| `npm audit` (incl. dev) | **found 0 vulnerabilities** |
| `pip-audit -r services/search/requirements.txt` | No known vulnerabilities found |
| `npm run lint` (tsc for API + web) | pass |
| `npm run format:check` | pass |
| API tests (Vitest 5 + Supertest, real PostgreSQL + FastAPI) | **55 / 55** incl. 17 concurrency tests |
| FastAPI tests (Pytest + HTTPX) | **31 / 31** |
| Frontend tests (Vitest 5 + RTL) | **8 / 8** |
| API build, Next.js production build | pass |
| Playwright E2E (full stack + worker) | **7 / 7** |
| Prisma: generate 6.19.3, migration ⇔ schema diff | identical |
| Workflow schema validation (`@action-validator/cli`) | ci, codeql, release valid |
| Docker image builds | **not run locally** (no Docker daemon / Docker Hub access in this environment); dependency changes don't touch the Dockerfiles; the CI `docker` job rebuilds all three images |

## Remaining vulnerabilities
None reported by npm audit (production or dev) or pip-audit at the time of writing. Trivy results will appear in the repository's Security tab after the next CI run.

## Secrets check
The change set touches only `package.json` files, `package-lock.json`, two workflow files and documentation. No credentials, tokens or `.env` files were added (pattern scan of the diff, `.env*` still git-ignored).
