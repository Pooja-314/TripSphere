# Security

## Controls

| Area | Implementation | Evidence |
|---|---|---|
| Password storage | bcrypt (cost 12 in prod, 4 in tests); policy ≥ 10 chars, upper, lower, digit (server Zod + client Zod) | `auth.test.ts` registers and asserts `$2a$`/`$2b$` hash; weak password → 400 |
| Login enumeration | Same error text for unknown email vs wrong password; dummy bcrypt compare equalises timing | `auth.test.ts` "same error" |
| Access tokens | HS256 JWT, 15 min, `algorithms: ['HS256']` pinned (blocks `alg: none`); user re-loaded from DB per request so deactivation/role changes apply instantly | forged, expired, `none`-alg and deactivated-user tests |
| Refresh tokens | 48 random bytes, only SHA-256 stored, httpOnly + SameSite=Strict + path `/api/auth` (+ Secure in prod); **rotated on every use**; atomic single-use via `UPDATE … WHERE revoked_at IS NULL`; reuse of a rotated token revokes the whole family and is audited | rotation, reuse-detection and concurrent-refresh tests |
| Session revocation | logout, password change, admin role change and deactivation revoke refresh tokens | tests in auth/roles suites |
| RBAC | `requireRole` on manager/support/admin routers; registration cannot self-assign a role | RBAC matrix test |
| Resource authorization | managers only touch properties they manage; bookings readable by owner, own-property manager, support, admin; others get **404** (no id probing); holds owner-only; fee waivers staff-only | ownership tests in auth/bookings/roles suites |
| Input validation | Zod on every body/query/param (strict objects where mass-assignment matters, e.g. `PATCH /auth/me` rejects `role`); Pydantic on FastAPI; JSON body limit 100 kb (webhook 64 kb); malformed JSON → 400 | `bookings.test.ts` "validates inputs" |
| Payment data | No PAN ever accepted: only sandbox tokens from an enum; amounts and currency always taken from the server-side reservation, and verified against the provider's charge | amount-mismatch test |
| Webhooks | HMAC-SHA256 over `timestamp.body`, constant-time compare, 5-min replay window, raw-body verification, event-id dedupe, payload status never trusted (charge re-read) | INC-4 tests |
| Rate limiting | 300 req/min per client on `/api`; 20 **failed** auth attempts / 15 min (`skipSuccessfulRequests`); per-user active-hold cap (5) to stop inventory hoarding | hold-cap test |
| Headers | Helmet (CSP, HSTS in prod, nosniff, frame-ancestors), `x-powered-by` off; Next.js adds X-Frame-Options DENY, Referrer-Policy, Permissions-Policy | observability test asserts headers |
| CORS | explicit origin allow-list, credentials, fixed method/header lists | evil-origin test |
| Internal service auth | FastAPI `/pricing/*`, `/internal/*` require `X-Internal-Key` (constant-time compare); web proxy forwards only public GET prefixes; FastAPI DB session is read-only | `test_pricing_quote_requires_internal_key` |
| Audit | `audit_logs` rows for auth events, every reservation/payment/refund transition, support lookups/verifications, admin changes, inventory edits; each with actor and request id | support audit-trail test |
| Request IDs | accepted if well-formed, else generated; echoed in `x-request-id` and every error body; propagated to FastAPI | observability test |
| Sensitive-data redaction | pino redacts authorization, cookies, internal key, set-cookie, passwords, tokens, payment tokens, guest phone; emails logged masked (`t***@…`) | `lib/logger.ts` |
| Secrets | Validated at boot (min lengths); `.env*` git-ignored except `.env.example` placeholders; CI runs gitleaks, Trivy secret scan | `config.ts`, `ci.yml` |
| Containers | non-root users, tini as PID 1, no dev tooling in API runtime image, DB/Redis/search ports bound to loopback in compose and closed in the prod overlay | Dockerfiles, compose |
| Metrics | `/metrics` requires the internal key in production | `app.ts` |

## Threats considered (STRIDE summary)

| Threat | Mitigation |
|---|---|
| Spoofing a user | short JWTs, refresh rotation + reuse detection, DB re-check per request |
| Tampering with price | server-side quote stored on the hold; client never sends amounts |
| Forged payment success | signed webhooks + provider re-read + amount verification |
| Repudiation | audit log with actor + request id on every state change |
| Information disclosure | 404 for foreign bookings, support verification before disclosure, log redaction |
| Denial of service / inventory hoarding | rate limits, JSON size limits, max 5 active holds/user, 10-min TTL |
| Elevation of privilege | role only changeable by admins (not self), strict Zod objects, per-resource checks |

## Dependency vulnerabilities
npm audit, pip-audit, Trivy and gitleaks run on every push. The December 2026 remediation (Prisma transitive deps, Zod, Vitest) is documented in [SECURITY_REMEDIATION.md](SECURITY_REMEDIATION.md).

## Reporting
Synthetic project: report issues privately to the repository owner. No real customer data is processed.
