# Integrations

| Integration | Mode | Real or simulated | Code | Safeguards |
|---|---|---|---|---|
| Payments | `sandbox` provider | **SIMULATED** (no money, no card data; state in `sandbox_charges`) | `apps/api/src/integrations/payments.ts` | idempotent charge per payment id, server-side charge lookup (verification), HMAC-signed webhooks re-signed per delivery attempt, 5-min replay window, event-id dedupe, idempotent refunds per refund id, worker retries with exponential backoff |
| Email | SMTP via nodemailer | **REAL SMTP** to Mailpit in compose (catches all mail locally); **SIMULATED** JSON transport when `SMTP_URL` is empty | `integrations/email.ts`, worker `email` queue | 5 s connection/socket timeouts, 5 attempts with backoff, dead-letter, addresses masked in logs |
| Maps / geocoding | `GEOCODER=mock` (default) or `nominatim` | mock = **SIMULATED** city centroids; nominatim = **REAL** OpenStreetMap API (free, no key) | `integrations/geocoding.ts` | 4 s timeout, 1 retry, identifying User-Agent per Nominatim policy, failure saves the property without coordinates instead of failing the request; frontend links to openstreetmap.org |
| Hotel inventory supplier | "MockBeds" feed | **SIMULATED** third-party API | `integrations/supplier.ts`, `POST /api/admin/integrations/supplier/sync` | API-key auth (wrong key → 502), timeout mode, idempotent upsert by `external_ref`, only adds missing nights (never overwrites booked inventory), audited |
| Pricing engine | FastAPI over HTTP | **REAL** internal service | `integrations/pricing.ts` | `X-Internal-Key`, 3 s timeout, 2 retries on network/5xx/429 only, 4xx mapped (422/404), fails closed with 503 |

## Retry and timeout policy (`lib/http.ts`)
`fetchJson(url, {timeoutMs = 3000, retries = 2})` uses `AbortSignal.timeout`, retries only network errors, timeouts, 5xx and 429, with 200 ms × 2ⁿ backoff. Client errors (4xx) are never retried.

## Sandbox payment tokens

| Token | Provider outcome | What the platform does |
|---|---|---|
| `tok_success` | charge succeeded | verifies charge, converts hold, `CONFIRMED` |
| `tok_declined` | failed `card_declined` | payment `FAILED`, retry allowed (max 3) |
| `tok_insufficient_funds` | failed `insufficient_funds` | same as declined |
| `tok_timeout` | charge succeeded, response lost | `202 PENDING`; webhook (or reconciler) confirms |

## Webhook format
```
POST /api/webhooks/payments
X-Sandbox-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>
{"id":"evt_…","type":"charge.succeeded","created":…,"data":{"id":"ch_…","metadata":{"paymentId":"…"}}}
```

## Swapping in a real provider
Implement the same four functions (`createCharge`, `getCharge`, `findChargeByIdempotencyKey`, `refund`) and `verifyWebhookSignature` against e.g. a PSP's test mode; the consistency engine is unchanged because it only trusts provider reads, never client claims.
