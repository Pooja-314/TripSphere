from datetime import UTC, date, datetime, timedelta
from decimal import Decimal as D

import pytest

from app.pricing import (
    NightInput,
    PricingError,
    RateInput,
    cancellation_fee,
    check_in_deadline,
    gst_rate,
    money,
    occupancy_factor,
    quote,
)

RATE = RateInput(D("4000.00"), D("800.00"), D(0), base_occupancy=2, max_occupancy=3)


def nights(n, mult="1.000", occ="0.5", start=date(2027, 1, 10)):
    return [NightInput(start + timedelta(days=i), D(mult), D(occ)) for i in range(n)]


def test_money_rejects_float_and_rounds_half_up():
    with pytest.raises(TypeError):
        money(0.1)
    assert money(D("2.005")) == D("2.01")
    assert money(D("2.004")) == D("2.00")


def test_basic_quote_adds_up_exactly():
    q = quote(RATE, nights(2), adults=2, children=0, units=1)
    assert q["subtotal"] == "8000.00"
    assert q["tax_total"] == "400.00"  # 5 % slab at 4,000/night
    assert q["total"] == "8400.00"
    assert sum(D(line["total"]) for line in q["lines"]) == D(q["total"])


def test_seasonal_and_occupancy_multipliers_stack():
    q = quote(RATE, nights(1, mult="1.250", occ="0.95"), 2, 0, 1)
    line = q["lines"][0]
    assert line["room_rate"] == "6000.00"  # 4000 * 1.25 * 1.20
    assert line["occupancy_factor"] == "1.20"


@pytest.mark.parametrize(
    "ratio,factor",
    [("0", "0.95"), ("0.29", "0.95"), ("0.30", "1.00"), ("0.75", "1.10"), ("0.90", "1.20"), ("1", "1.20")],
)
def test_occupancy_bands(ratio, factor):
    assert occupancy_factor(D(ratio)) == D(factor)


def test_gst_slab_boundary_is_inclusive_at_7500():
    assert gst_rate(D("7500.00")) == D("0.05")
    assert gst_rate(D("7500.01")) == D("0.18")


def test_extra_guest_fee_and_capacity():
    q = quote(RATE, nights(1), adults=3, children=0, units=1)
    assert q["extra_guests"] == 1 and q["lines"][0]["gross"] == "4800.00"
    with pytest.raises(PricingError):
        quote(RATE, nights(1), adults=3, children=1, units=1)


def test_discounts_rate_plan_then_long_stay():
    rate = RateInput(D("1000.00"), D(0), D(10), 2, 2)
    q = quote(rate, nights(7), 2, 0, 1)
    # 1000 -> 900 (plan 10 %) -> 810 (long stay 10 %) per night
    assert q["lines"][0]["net"] == "810.00"
    assert q["discount_total"] == "1330.00"
    assert q["discounts_applied"]["long_stay_percent"] == "10"


def test_each_room_needs_an_adult_and_no_empty_stays():
    with pytest.raises(PricingError):
        quote(RATE, nights(1), adults=1, children=1, units=2)
    with pytest.raises(PricingError):
        quote(RATE, [], 2, 0, 1)


def test_high_slab_tax_per_unit_not_per_booking():
    # 2 rooms at 5,000 = 10,000 gross but per-unit 5,000 -> 5 % slab
    q = quote(RateInput(D("5000.00"), D(0), D(0), 2, 2), nights(1), 4, 0, 2)
    assert q["lines"][0]["tax_rate"] == "0.05"


CI = date(2027, 3, 10)


def ist(y, m, d, hh, mm):
    return datetime(y, m, d, hh, mm, tzinfo=UTC) - timedelta(hours=5, minutes=30)


def test_deadline_uses_property_timezone():
    assert check_in_deadline(CI, "14:00", "Asia/Kolkata") == datetime(2027, 3, 10, 8, 30, tzinfo=UTC)
    assert check_in_deadline(CI, "14:00", "America/New_York").hour == 19  # EST (UTC-5), before DST switch


def test_flexible_boundary_exactly_24h_is_free():
    at = ist(2027, 3, 9, 14, 0)
    assert cancellation_fee("FLEXIBLE", D(9000), D(4500), CI, "14:00", "Asia/Kolkata", at)["fee"] == "0.00"
    late = at + timedelta(minutes=1)
    r = cancellation_fee("FLEXIBLE", D(9000), D(4500), CI, "14:00", "Asia/Kolkata", late)
    assert r["fee"] == "4500.00" and r["refund"] == "4500.00"


def test_timezone_boundary_same_utc_instant_different_outcome():
    at = datetime(2027, 3, 9, 9, 0, tzinfo=UTC)  # 14:30 IST (inside 24h), 04:00 New York (outside)
    assert cancellation_fee("FLEXIBLE", D(100), D(50), CI, "14:00", "Asia/Kolkata", at)["fee"] == "50.00"
    assert cancellation_fee("FLEXIBLE", D(100), D(50), CI, "14:00", "America/New_York", at)["fee"] == "0.00"


def test_moderate_and_non_refundable():
    total, first = D("10000.01"), D(5000)
    week = ist(2027, 3, 3, 14, 0)
    assert cancellation_fee("MODERATE", total, first, CI, "14:00", "Asia/Kolkata", week)["fee"] == "0.00"
    mid = ist(2027, 3, 6, 12, 0)
    assert cancellation_fee("MODERATE", total, first, CI, "14:00", "Asia/Kolkata", mid)["fee"] == "5000.01"
    assert (
        cancellation_fee("NON_REFUNDABLE", total, first, CI, "14:00", "Asia/Kolkata", week)["refund"]
        == "0.00"
    )


def test_after_check_in_is_full_fee_and_naive_rejected():
    after = ist(2027, 3, 10, 15, 0)
    assert cancellation_fee("FLEXIBLE", D(100), D(50), CI, "14:00", "Asia/Kolkata", after)["fee"] == "100.00"
    with pytest.raises(PricingError):
        cancellation_fee("FLEXIBLE", D(100), D(50), CI, "14:00", "Asia/Kolkata", datetime(2027, 3, 1))
