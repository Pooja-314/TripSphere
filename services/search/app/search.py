"""Search, availability aggregation, ranking, recommendations and analytics (read-only SQL)."""

from __future__ import annotations

import math
from collections import defaultdict
from datetime import date, timedelta
from decimal import Decimal

from .pricing import NightInput, PricingError, RateInput, quote

# Ranking weights (sum = 1). Rationale in docs/TECHNICAL_DECISIONS.md#ranking.
W_RATING, W_PRICE, W_POPULARITY, W_CONFIDENCE, W_AVAILABILITY = (
    Decimal("0.35"),
    Decimal("0.25"),
    Decimal("0.15"),
    Decimal("0.15"),
    Decimal("0.10"),
)
REVIEW_PRIOR = 50  # reviews needed before a rating counts at half confidence


def stay_dates(check_in: date, check_out: date) -> list[date]:
    return [check_in + timedelta(days=i) for i in range((check_out - check_in).days)]


def _load(cur, property_ids: list[str], check_in: date, check_out: date):
    cur.execute(
        """SELECT rt.id, rt.property_id, rt.name, rt.description, rt.bed_type, rt.size_sqm,
                  rt.base_occupancy, rt.max_occupancy, rt.total_rooms, rt.amenities
           FROM room_types rt WHERE rt.property_id = ANY(%s::uuid[]) AND rt.is_active ORDER BY rt.name""",
        (property_ids,),
    )
    rooms = cur.fetchall()
    rt_ids = [r["id"] for r in rooms]
    cur.execute(
        """SELECT id, room_type_id, code, name, base_rate, extra_guest_fee, discount_percent, meal_plan,
                  cancellation_policy FROM rate_plans WHERE room_type_id = ANY(%s::uuid[]) AND is_active
           ORDER BY base_rate""",
        (rt_ids,),
    )
    plans = defaultdict(list)
    for p in cur.fetchall():
        plans[p["room_type_id"]].append(p)
    cur.execute(
        """SELECT room_type_id, date, total_units, held_units, booked_units FROM room_inventory
           WHERE room_type_id = ANY(%s::uuid[]) AND date >= %s AND date < %s""",
        (rt_ids, check_in, check_out),
    )
    inv = {(r["room_type_id"], r["date"]): r for r in cur.fetchall()}
    cur.execute(
        """SELECT property_id, start_date, end_date, multiplier FROM seasonal_rates
           WHERE property_id = ANY(%s::uuid[]) AND start_date < %s AND end_date >= %s""",
        (property_ids, check_out, check_in),
    )
    seasons = defaultdict(list)
    for s in cur.fetchall():
        seasons[s["property_id"]].append(s)
    return rooms, plans, inv, seasons


def _seasonal(seasons: list[dict], d: date) -> Decimal:
    # Overlapping seasons: the highest multiplier wins (documented assumption).
    mults = [s["multiplier"] for s in seasons if s["start_date"] <= d <= s["end_date"]]
    return max(mults) if mults else Decimal("1.000")


def room_offers(room, plans, inv, seasons, check_in, check_out, adults, children, units) -> dict:
    """Availability + priced rate plans for one room type."""
    dates = stay_dates(check_in, check_out)
    nights, free = [], []
    for d in dates:
        row = inv.get((room["id"], d))
        if row is None or row["total_units"] == 0:
            free.append(0)
            nights.append(NightInput(d, _seasonal(seasons, d), Decimal(1)))
            continue
        used = row["held_units"] + row["booked_units"]
        free.append(row["total_units"] - used)
        nights.append(NightInput(d, _seasonal(seasons, d), Decimal(used) / Decimal(row["total_units"])))
    available_units = min(free) if free else 0
    offers = []
    for p in plans:
        rate = RateInput(
            p["base_rate"],
            p["extra_guest_fee"],
            p["discount_percent"],
            room["base_occupancy"],
            room["max_occupancy"],
        )
        try:
            q = quote(rate, nights, adults, children, units)
        except PricingError as e:
            offers.append(
                {"rate_plan_id": str(p["id"]), "code": p["code"], "name": p["name"], "error": str(e)}
            )
            continue
        offers.append(
            {
                "rate_plan_id": str(p["id"]),
                "code": p["code"],
                "name": p["name"],
                "meal_plan": p["meal_plan"],
                "cancellation_policy": p["cancellation_policy"],
                "quote": q,
            }
        )
    return {
        "room_type_id": str(room["id"]),
        "name": room["name"],
        "description": room["description"],
        "bed_type": room["bed_type"],
        "size_sqm": room["size_sqm"],
        "max_occupancy": room["max_occupancy"],
        "amenities": room["amenities"],
        "available_units": max(available_units, 0),
        "is_available": available_units >= units and any("quote" in o for o in offers),
        "occupancy_ratio": str(max((n.occupancy_ratio for n in nights), default=Decimal(0))),
        "total_rooms": room["total_rooms"],
        "rate_plans": offers,
    }


def property_availability(cur, property_id, check_in, check_out, adults, children, units) -> dict | None:
    cur.execute("SELECT * FROM properties WHERE id = %s AND status = 'ACTIVE'", (property_id,))
    prop = cur.fetchone()
    if not prop:
        return None
    rooms, plans, inv, seasons = _load(cur, [prop["id"]], check_in, check_out)
    return {
        "property_id": str(prop["id"]),
        "currency": prop["currency"],
        "check_in": check_in.isoformat(),
        "check_out": check_out.isoformat(),
        "room_types": [
            room_offers(
                r, plans[r["id"]], inv, seasons[prop["id"]], check_in, check_out, adults, children, units
            )
            for r in rooms
        ],
    }


def score(prop: dict, price: Decimal, pmin: Decimal, pmax: Decimal, max_bookings: int, avail_ratio: Decimal):
    rating = Decimal(prop["guest_rating"]) / 5
    price_s = Decimal(1) if pmax == pmin else (pmax - price) / (pmax - pmin)
    pop = (
        Decimal(0)
        if max_bookings == 0
        else Decimal(str(round(math.log1p(prop["bookings_90d"]) / math.log1p(max_bookings), 6)))
    )
    conf = Decimal(prop["review_count"]) / Decimal(prop["review_count"] + REVIEW_PRIOR)
    s = (
        W_RATING * rating
        + W_PRICE * price_s
        + W_POPULARITY * pop
        + W_CONFIDENCE * conf
        + W_AVAILABILITY * avail_ratio
    )
    return s.quantize(Decimal("0.0001")), {
        "rating": str(rating.quantize(Decimal("0.001"))),
        "price": str(price_s.quantize(Decimal("0.001"))),
        "popularity": str(pop),
        "review_confidence": str(conf.quantize(Decimal("0.001"))),
        "availability": str(avail_ratio.quantize(Decimal("0.001"))),
    }


def search(cur, q) -> dict:
    cur.execute(
        """SELECT p.*, COALESCE(b.n, 0) AS bookings_90d FROM properties p
           LEFT JOIN (SELECT property_id, count(*) AS n FROM reservations
                      WHERE status = 'CONFIRMED' AND created_at > now() - interval '90 days' GROUP BY 1) b
             ON b.property_id = p.id
           WHERE p.status = 'ACTIVE' AND (%(dest)s = '' OR p.city ILIKE %(dest)s OR p.country ILIKE %(dest)s)
             AND (%(min_stars)s = 0 OR p.star_rating >= %(min_stars)s)
             AND p.amenities @> %(amen)s::text[]""",
        {"dest": q.destination.strip(), "min_stars": q.min_stars, "amen": q.amenities},
    )
    props = cur.fetchall()
    if not props:
        return {"total": 0, "page": q.page, "page_size": q.page_size, "results": []}
    rooms, plans, inv, seasons = _load(cur, [p["id"] for p in props], q.check_in, q.check_out)
    by_prop = defaultdict(list)
    for r in rooms:
        by_prop[r["property_id"]].append(r)

    nights = (q.check_out - q.check_in).days
    hits = []
    for p in props:
        best, avail_ratio = None, Decimal(0)
        for r in by_prop[p["id"]]:
            o = room_offers(
                r,
                plans[r["id"]],
                inv,
                seasons[p["id"]],
                q.check_in,
                q.check_out,
                q.adults,
                q.children,
                q.rooms,
            )
            if not o["is_available"]:
                continue
            avail_ratio = max(avail_ratio, Decimal(o["available_units"]) / Decimal(max(r["total_rooms"], 1)))
            for rp in o["rate_plans"]:
                if "quote" in rp and (best is None or Decimal(rp["quote"]["total"]) < Decimal(best["total"])):
                    best = {"total": rp["quote"]["total"], "room_type": o["name"], "rate_plan": rp["name"]}
        if best is None:
            continue
        nightly = (Decimal(best["total"]) / nights).quantize(Decimal("0.01"))
        if q.min_price is not None and nightly < q.min_price:
            continue
        if q.max_price is not None and nightly > q.max_price:
            continue
        hits.append({"p": p, "best": best, "nightly": nightly, "avail": avail_ratio})

    if hits:
        pmin, pmax = min(h["nightly"] for h in hits), max(h["nightly"] for h in hits)
        maxb = max(h["p"]["bookings_90d"] for h in hits)
        for h in hits:
            h["score"], h["score_parts"] = score(h["p"], h["nightly"], pmin, pmax, maxb, h["avail"])
    sorters = {
        "relevance": lambda h: (-h["score"], h["nightly"]),
        "price_asc": lambda h: (h["nightly"], -h["score"]),
        "price_desc": lambda h: (-h["nightly"], -h["score"]),
        "rating": lambda h: (-h["p"]["guest_rating"], -h["p"]["review_count"]),
        "stars": lambda h: (-h["p"]["star_rating"], h["nightly"]),
    }
    hits.sort(key=sorters[q.sort])
    start = (q.page - 1) * q.page_size
    return {
        "total": len(hits),
        "page": q.page,
        "page_size": q.page_size,
        "results": [
            {
                "id": str(h["p"]["id"]),
                "slug": h["p"]["slug"],
                "name": h["p"]["name"],
                "city": h["p"]["city"],
                "country": h["p"]["country"],
                "star_rating": h["p"]["star_rating"],
                "guest_rating": str(h["p"]["guest_rating"]),
                "review_count": h["p"]["review_count"],
                "amenities": h["p"]["amenities"],
                "image": (h["p"]["images"] or [None])[0],
                "currency": h["p"]["currency"],
                "nightly_from": str(h["nightly"]),
                "total_from": h["best"]["total"],
                "cheapest_room": h["best"]["room_type"],
                "cheapest_plan": h["best"]["rate_plan"],
                "score": str(h["score"]),
                "score_breakdown": h["score_parts"],
            }
            for h in hits[start : start + q.page_size]
        ],
    }


def quote_for_plan(cur, rate_plan_id, check_in, check_out, adults, children, units) -> dict | None:
    cur.execute(
        """SELECT rp.id AS rate_plan_id, rt.id AS room_type_id, p.id AS property_id
           FROM rate_plans rp JOIN room_types rt ON rt.id = rp.room_type_id JOIN properties p ON p.id = rt.property_id
           WHERE rp.id = %s AND rp.is_active AND rt.is_active AND p.status = 'ACTIVE'""",
        (rate_plan_id,),
    )
    ids = cur.fetchone()
    if not ids:
        return None
    rooms, plans, inv, seasons = _load(cur, [ids["property_id"]], check_in, check_out)
    room = next(r for r in rooms if r["id"] == ids["room_type_id"])
    plan = [p for p in plans[room["id"]] if p["id"] == ids["rate_plan_id"]]
    o = room_offers(
        room, plan, inv, seasons[ids["property_id"]], check_in, check_out, adults, children, units
    )
    cur.execute(
        "SELECT currency, timezone, check_in_time FROM properties WHERE id = %s", (ids["property_id"],)
    )
    prop = cur.fetchone()
    rp = o["rate_plans"][0]
    if "error" in rp:
        raise PricingError(rp["error"])
    return {
        "property_id": str(ids["property_id"]),
        "room_type_id": str(room["id"]),
        "rate_plan_id": rate_plan_id,
        "currency": prop["currency"],
        "timezone": prop["timezone"],
        "check_in_time": prop["check_in_time"],
        "cancellation_policy": rp["cancellation_policy"],
        "available_units": o["available_units"],
        "is_available": o["is_available"],
        "quote": rp["quote"],
    }


def recommendations(cur, property_id: str | None, user_id: str | None, limit: int) -> list[dict]:
    """Content-based: same city first, then similar star band, amenity overlap (Jaccard) and rating.
    For a user, seeds are cities of their past confirmed stays; cold start falls back to top-rated."""
    seed_cities: list[str] = []
    exclude: list[str] = []
    seed_amen: set[str] = set()
    seed_stars = None
    if property_id:
        cur.execute("SELECT city, star_rating, amenities FROM properties WHERE id = %s", (property_id,))
        s = cur.fetchone()
        if s:
            seed_cities, seed_stars, seed_amen = [s["city"]], s["star_rating"], set(s["amenities"])
            exclude.append(property_id)
    elif user_id:
        cur.execute(
            """SELECT p.id, p.city, p.amenities FROM reservations r JOIN properties p ON p.id = r.property_id
               WHERE r.user_id = %s AND r.status = 'CONFIRMED' ORDER BY r.created_at DESC LIMIT 10""",
            (user_id,),
        )
        for row in cur.fetchall():
            seed_cities.append(row["city"])
            seed_amen |= set(row["amenities"])
            exclude.append(str(row["id"]))
    cur.execute(
        """SELECT id, slug, name, city, country, star_rating, guest_rating, review_count, amenities, images, currency
           FROM properties WHERE status = 'ACTIVE' AND NOT (id = ANY(%s::uuid[]))""",
        (exclude,),
    )
    scored = []
    for p in cur.fetchall():
        amen = set(p["amenities"])
        jac = len(amen & seed_amen) / len(amen | seed_amen) if (amen | seed_amen) else 0
        s = (2.0 if p["city"] in seed_cities else 0) + jac + float(p["guest_rating"]) / 5
        if seed_stars is not None:
            s += 0.5 * (1 - abs(p["star_rating"] - seed_stars) / 4)
        reason = (
            "Same destination"
            if p["city"] in seed_cities
            else ("Similar amenities" if jac > 0.3 else "Top rated")
        )
        scored.append(
            (
                s,
                {
                    **{k: (str(v) if k in ("id", "guest_rating") else v) for k, v in p.items()},
                    "image": (p["images"] or [None])[0],
                    "reason": reason,
                },
            )
        )
    scored.sort(key=lambda t: -t[0])
    return [x[1] for x in scored[:limit]]


def destination_analytics(cur) -> list[dict]:
    cur.execute(
        """SELECT p.city, p.country, count(DISTINCT p.id) AS properties,
                  min(rp.base_rate) AS from_rate, round(avg(p.guest_rating), 1) AS avg_rating,
                  (SELECT count(*) FROM reservations r JOIN properties p2 ON p2.id = r.property_id
                    WHERE p2.city = p.city AND r.status = 'CONFIRMED'
                      AND r.created_at > now() - interval '30 days') AS bookings_30d,
                  (array_agg(p.images[1]))[1] AS image
           FROM properties p JOIN room_types rt ON rt.property_id = p.id JOIN rate_plans rp ON rp.room_type_id = rt.id
           WHERE p.status = 'ACTIVE' GROUP BY p.city, p.country ORDER BY bookings_30d DESC, properties DESC"""
    )
    return [
        {**r, "from_rate": str(r["from_rate"]), "avg_rating": str(r["avg_rating"])} for r in cur.fetchall()
    ]


def property_analytics(cur, property_id: str, start: date, end: date) -> dict:
    """Occupancy, ADR and RevPAR for a date window (end exclusive)."""
    cur.execute(
        """SELECT coalesce(sum(total_units), 0) AS room_nights, coalesce(sum(booked_units), 0) AS sold
           FROM room_inventory ri JOIN room_types rt ON rt.id = ri.room_type_id
           WHERE rt.property_id = %s AND ri.date >= %s AND ri.date < %s""",
        (property_id, start, end),
    )
    inv = cur.fetchone()
    cur.execute(
        """SELECT status, count(*) AS n, coalesce(sum(total_amount), 0) AS amount FROM reservations
           WHERE property_id = %s AND check_in >= %s AND check_in < %s GROUP BY status""",
        (property_id, start, end),
    )
    by_status = {r["status"]: {"count": r["n"], "amount": str(r["amount"])} for r in cur.fetchall()}
    revenue = Decimal(by_status.get("CONFIRMED", {}).get("amount", "0"))
    sold, nights = int(inv["sold"]), int(inv["room_nights"])
    q2 = Decimal("0.01")
    return {
        "property_id": property_id,
        "from": start.isoformat(),
        "to": end.isoformat(),
        "room_nights_available": nights,
        "room_nights_sold": sold,
        "occupancy_percent": str((Decimal(sold) * 100 / nights).quantize(q2)) if nights else "0.00",
        "confirmed_revenue": str(revenue),
        "adr": str((revenue / sold).quantize(q2)) if sold else "0.00",
        "revpar": str((revenue / nights).quantize(q2)) if nights else "0.00",
        "reservations_by_status": by_status,
    }
