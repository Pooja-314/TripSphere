"""TripSphere pricing engine.

Pure functions, no I/O. Every monetary value is a ``Decimal``; floats are rejected at the
boundary so binary rounding can never leak into a price. Lines are rounded half-up to 2 dp
(paise), and totals are sums of rounded lines so the breakdown always adds up exactly.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from decimal import ROUND_HALF_UP, Decimal
from zoneinfo import ZoneInfo

CENT = Decimal("0.01")
ZERO = Decimal(0)

# India hotel GST (post Sept-2025 rationalisation): room tariff per unit per night
# up to INR 7,500 -> 5 %, above -> 18 %. Configurable assumption, see docs/TECHNICAL_DECISIONS.md.
GST_THRESHOLD = Decimal(7500)
GST_LOW = Decimal("0.05")
GST_HIGH = Decimal("0.18")

# Occupancy-based demand factor: (min occupancy ratio, multiplier), checked top-down.
OCCUPANCY_BANDS: tuple[tuple[Decimal, Decimal], ...] = (
    (Decimal("0.90"), Decimal("1.20")),
    (Decimal("0.75"), Decimal("1.10")),
    (Decimal("0.30"), Decimal("1.00")),
    (ZERO, Decimal("0.95")),
)
LONG_STAY_NIGHTS = 7
LONG_STAY_DISCOUNT = Decimal(10)  # percent


def money(value: Decimal) -> Decimal:
    if isinstance(value, float):
        raise TypeError("float is not allowed for money")
    return value.quantize(CENT, rounding=ROUND_HALF_UP)


def occupancy_factor(ratio: Decimal) -> Decimal:
    for floor, factor in OCCUPANCY_BANDS:
        if ratio >= floor:
            return factor
    return Decimal("1.00")


def gst_rate(per_unit_nightly: Decimal) -> Decimal:
    return GST_LOW if per_unit_nightly <= GST_THRESHOLD else GST_HIGH


@dataclass(frozen=True)
class NightInput:
    date: date
    seasonal_multiplier: Decimal  # 1.000 when no season applies
    occupancy_ratio: Decimal  # (held + booked) / total for that night, 0..1


@dataclass(frozen=True)
class RateInput:
    base_rate: Decimal
    extra_guest_fee: Decimal
    discount_percent: Decimal
    base_occupancy: int
    max_occupancy: int


class PricingError(ValueError):
    pass


def quote(rate: RateInput, nights: list[NightInput], adults: int, children: int, units: int) -> dict:
    if not nights:
        raise PricingError("stay must be at least one night")
    if units < 1 or adults < 1 or children < 0:
        raise PricingError("invalid guest or room count")
    guests = adults + children
    if guests > rate.max_occupancy * units:
        raise PricingError(
            f"{guests} guests exceed capacity of {rate.max_occupancy * units} for {units} room(s)"
        )
    if adults < units:
        raise PricingError("each room needs at least one adult")

    extra_guests = max(0, guests - rate.base_occupancy * units)
    plan_pct = rate.discount_percent
    los_pct = LONG_STAY_DISCOUNT if len(nights) >= LONG_STAY_NIGHTS else ZERO

    lines = []
    subtotal = discount_total = tax_total = ZERO
    for n in nights:
        demand = occupancy_factor(n.occupancy_ratio)
        room_rate = money(rate.base_rate * n.seasonal_multiplier * demand)
        gross = money(room_rate * units + rate.extra_guest_fee * extra_guests)
        after_plan = money(gross * (100 - plan_pct) / 100)
        net = money(after_plan * (100 - los_pct) / 100)
        discount = gross - net
        tax_rate = gst_rate(net / units)
        tax = money(net * tax_rate)
        lines.append(
            {
                "date": n.date.isoformat(),
                "room_rate": str(room_rate),
                "seasonal_multiplier": str(n.seasonal_multiplier),
                "occupancy_factor": str(demand),
                "gross": str(gross),
                "discount": str(discount),
                "net": str(net),
                "tax_rate": str(tax_rate),
                "tax": str(tax),
                "total": str(net + tax),
            }
        )
        subtotal += gross
        discount_total += discount
        tax_total += tax

    total = subtotal - discount_total + tax_total
    return {
        "nights": len(nights),
        "units": units,
        "adults": adults,
        "children": children,
        "extra_guests": extra_guests,
        "discounts_applied": {"rate_plan_percent": str(plan_pct), "long_stay_percent": str(los_pct)},
        "lines": lines,
        "subtotal": str(subtotal),
        "discount_total": str(discount_total),
        "tax_total": str(tax_total),
        "total": str(total),
    }


def check_in_deadline(check_in: date, check_in_time: str, tz: str) -> datetime:
    """Local check-in instant in the property's timezone, returned in UTC."""
    hh, mm = (int(x) for x in check_in_time.split(":"))
    local = datetime.combine(check_in, time(hh, mm), tzinfo=ZoneInfo(tz))
    return local.astimezone(UTC)


def cancellation_fee(
    policy: str,
    total: Decimal,
    first_night_total: Decimal,
    check_in: date,
    check_in_time: str,
    tz: str,
    cancelled_at: datetime,
) -> dict:
    """Fee kept by the property; the rest is refunded. Windows are measured against the
    property's *local* check-in time, so a 23:30 IST cancellation is judged in IST, not UTC."""
    if cancelled_at.tzinfo is None:
        raise PricingError("cancelled_at must be timezone-aware")
    deadline = check_in_deadline(check_in, check_in_time, tz)
    lead = deadline - cancelled_at
    if policy == "NON_REFUNDABLE" or lead <= timedelta(0):
        fee, rule = total, "non-refundable or after check-in"
    elif policy == "FLEXIBLE":
        fee, rule = (
            (ZERO, "free >= 24h before check-in")
            if lead >= timedelta(hours=24)
            else (min(first_night_total, total), "first night within 24h")
        )
    elif policy == "MODERATE":
        if lead >= timedelta(days=7):
            fee, rule = ZERO, "free >= 7 days before check-in"
        elif lead >= timedelta(hours=24):
            fee, rule = money(total / 2), "50% between 7 days and 24h"
        else:
            fee, rule = total, "100% within 24h"
    else:
        raise PricingError(f"unknown policy {policy}")
    fee = money(fee)
    return {
        "policy": policy,
        "rule": rule,
        "deadline_utc": deadline.isoformat(),
        "hours_before_check_in": str((Decimal(int(lead.total_seconds())) / 3600).quantize(Decimal("0.1"))),
        "fee": str(fee),
        "refund": str(money(total - fee)),
    }
