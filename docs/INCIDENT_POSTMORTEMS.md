# Incident Simulations & Postmortems

Each incident below was **reproduced as an automated test** (`apps/api/tests/incidents.test.ts`, plus consistency tests) and passes in the last local run. Two were real defects found while building; the fixes are in the code.

---

## INC-1 Pricing service outage — holds must not allocate (simulated)
- **Trigger:** `PRICING_URL` pointed at a dead port.
- **Expected/observed:** `POST /api/holds` → `503 UPSTREAM_UNAVAILABLE` after 3 attempts (timeouts + backoff); **zero** units held; `/ready` → 503 with `pricing: down`.
- **Root cause class:** dependency failure. **Design response:** quote before the transaction, fail closed, never allocate without a server-side price.
- **Test:** `INC-1 pricing service outage`.

## INC-2 Payment provider timeout — charge succeeded, response lost (simulated)
- **Trigger:** token `tok_timeout`.
- **Observed:** API returns `202` with payment `PENDING`; reservation stays `PENDING_PAYMENT`; a second pay attempt is refused (`409 PAYMENT_IN_PROGRESS`). The signed webhook settles it to `CONFIRMED`. With the webhook also lost, the reconciler (payments `PENDING` > 2 min) settles it from the provider's record.
- **Why it matters:** guessing "confirmed" risks free rooms; guessing "failed" risks charging without a booking. The system never guesses.
- **Tests:** `INC-2 …` (webhook path and reconciler path). Verified manually with the real worker as well (pay → 202 → worker webhook → CONFIRMED).

## INC-3 Refund provider outage (simulated)
- **Trigger:** `sandboxControls.failNextRefunds = 100`, then cancel a paid booking.
- **Observed:** refund `PENDING` → 5 attempts with backoff → `FAILED` + `failed_jobs` row; after recovery, support retry → `SUCCEEDED`. Provider shows the amount refunded **exactly once** despite 6 calls (idempotency by refund id).
- **Test:** `INC-3 …`.

## INC-4 Forged and replayed webhooks (simulated attack)
- **Trigger:** bad signature, tampered body, 1-hour-old timestamp, and a correctly signed webhook that lies (`succeeded` for a declined charge).
- **Observed:** first three → 401; the liar → 200 but booking stays `PENDING_PAYMENT` because the charge is re-read from the provider.
- **Tests:** `INC-4 …`.

## INC-5 Redis unavailable (simulated)
- **Observed:** `enqueue` returns false, bookings and payments still succeed; with `REDIS_URL` empty the API runs sweepers in-process. Verified live: a 5-second hold expired via the in-process sweeper and `/ready` reported `redis: disabled`.
- **Test:** `INC-5 …`.

## INC-6 Concurrency: payment racing hold expiry (simulated)
- **Trigger:** settle a successful payment and run the expiry sweeper at the same moment, 5 times.
- **Observed:** each run ends in exactly one valid state — `CONFIRMED` with 2 booked room-nights, or `EXPIRED` with 0 booked and a full refund — and the inventory invariant holds.
- **Test:** `payment racing hold expiry …` in `consistency.test.ts`.

---

## PM-1 (real defect) Webhook retries rejected after 5 minutes
- **Detected:** running the real worker against queued events from an earlier session; every delivery failed with 401.
- **Root cause:** the sandbox signed the webhook once at enqueue time; BullMQ retries after the 5-minute replay window carried a stale timestamp, so correct verification rejected them.
- **Fix:** the worker signs at each delivery attempt, as real PSPs do (`worker.ts`). **Lesson:** replay protection and retries must be designed together.

## PM-2 (real defect) Shared-IP login lockout behind the web proxy
- **Detected:** Playwright suite — after several logins, `/api/auth/login` returned 429 for every user.
- **Root cause:** all browser traffic reaches the API from the Next.js server's IP, and the auth limiter counted successful logins too.
- **Fix:** limiter counts only failures (`skipSuccessfulRequests`), the web proxy forwards the client's `x-forwarded-for`, and the API trusts exactly one hop (`TRUST_PROXY=1`). **Lesson:** rate limits must be keyed on the real client and target the attack signal (failures).

---

## Postmortem template
**Summary** · **Impact** (users, bookings, money, duration) · **Timeline** (UTC) · **Root cause** · **Detection** (what alerted, what should have) · **Resolution** · **What went well / badly** · **Action items** (owner, due date) · **Invariant check results**.
