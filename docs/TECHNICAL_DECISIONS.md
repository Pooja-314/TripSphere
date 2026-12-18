# Technical Decisions

| # | Decision | Alternatives considered | Why |
|---|---|---|---|
| TD-1 | **PostgreSQL row locks + guarded UPDATE + CHECK constraint** for inventory | Redis locks (Redlock); SERIALIZABLE isolation with retries; optimistic version columns | Locks live with the data and the transaction; no lock lease can expire mid-commit. SERIALIZABLE would work but needs retry loops on every write and produces noisy aborts under contention. The CHECK constraint makes oversell impossible even for future bugs. Redis is explicitly not trusted (brief requirement). |
| TD-2 | One `room_inventory` row per room type per night | Count overlapping reservations at query time; range types with exclusion constraints | Per-night rows make the invariant local, allow partial-night manager edits, and give a natural lock granularity. Exclusion constraints suit 1 unit per resource, not N interchangeable rooms. |
| TD-3 | Holds as first-class rows with TTL, swept by DB queries | Redis key TTL | Expiry must release inventory transactionally; a Redis TTL cannot. Sweepers use `SKIP LOCKED` and also run in-process when Redis is absent. |
| TD-4 | Idempotency row inserted **before** the handler | Check-then-act; cache in Redis | Unique `(user, key)` makes concurrent duplicates lose at the database; stored response enables safe replay. |
| TD-5 | Payment settlement re-reads the provider | Trust webhook payload / client redirect | Verification against the provider defeats forged or lying payloads and handles lost responses identically to webhooks. |
| TD-6 | Pricing in Python with `Decimal`, called by Express for authoritative quotes | Price in Node with a decimal library; duplicate logic in both | One engine prices search results and checkout, so displayed and charged prices match; Python `Decimal` is the standard tool and satisfies the "Python pricing engine" boundary. |
| TD-7 | FastAPI is read-only (`default_transaction_read_only=on`) | Let FastAPI write analytics/caches | Single writer keeps all invariants in one codebase; enforced by the DB session, not by convention. |
| TD-8 | Prisma 6 Rust-free client (`engineType="client"` + `@prisma/adapter-pg`) | Classic query engine binary | No engine binary in images; same `pg` driver used for raw `FOR UPDATE` SQL. `prisma.config.ts` can switch migrations to the WASM engine (`PRISMA_WASM=1`) in networks that block engine downloads. |
| TD-9 | Raw SQL (tagged templates) only for locking/allocation | Prisma query builder everywhere | Prisma has no `FOR UPDATE`/`SKIP LOCKED`; tagged templates stay parameterised (no injection). |
| TD-10 | Refresh tokens: opaque, hashed, rotated, family revocation, httpOnly SameSite=Strict cookie scoped to `/api/auth` | Long-lived JWTs; tokens in localStorage | Limits XSS token theft and detects replay; access token kept only in memory. |
| TD-11 | Same-origin proxy in Next.js route handlers | Next `rewrites`; CORS from browser to API | Runtime-configurable upstreams (rewrites are baked at build), first-party cookies on any host, and an allow-list for FastAPI paths. |
| TD-12 | GST slabs: ≤ ₹7,500 per room-night 5 %, above 18 % (per unit, after discounts) | Flat 18 %; older 12 % slab | Reflects the post-September-2025 hotel GST rationalisation as understood at build time. Constants are isolated in `pricing.py`; this is a modelling assumption, not tax advice. |
| TD-13 | Sandbox provider persists state in PostgreSQL | In-memory mock | Survives restarts, supports idempotency and partial refunds realistically, and lets tests assert "refunded exactly once". |
| TD-14 | Money as 2-dp strings in JSON | Numbers | Avoids binary floating-point in clients; `Prisma.Decimal.prototype.toJSON` enforces it globally. |

## Ranking
`score = 0.35·(guest_rating/5) + 0.25·price_score + 0.15·popularity + 0.15·review_confidence + 0.10·availability`

| Signal | Definition | Assumption |
|---|---|---|
| price_score | `(max − nightly)/(max − min)` within the current result set (1 if all equal) | Cheaper is better *relative to the alternatives shown*, not absolutely |
| popularity | `log(1+confirmed bookings 90d) / log(1+max in set)` | Log damping stops one hotel dominating |
| review_confidence | `reviews/(reviews+50)` | A 4.9 from 3 reviews should not beat a 4.7 from 900 |
| availability | best `available_units/total_rooms` across sellable room types | Scarcity slightly lowers rank so travellers see bookable options first |

Sorting alternatives (price, rating, stars) bypass the score. Recommendations are content-based (same city > amenity Jaccard > rating > star proximity); for users, seeds are cities and amenities of past confirmed stays, falling back to top-rated.

## Occupancy pricing bands
`≥ 90 % → ×1.20 · ≥ 75 % → ×1.10 · ≥ 30 % → ×1.00 · < 30 % → ×0.95`, evaluated per night from live `held + booked`. Long-stay discount 10 % from 7 nights. Overlapping seasons → highest multiplier.
