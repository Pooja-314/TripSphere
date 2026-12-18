from datetime import timedelta
from decimal import Decimal as D

from .conftest import TODAY

KEY = {"X-Internal-Key": "test-internal-key"}


def stay(offset, nights=2):
    return {
        "check_in": str(TODAY + timedelta(days=offset)),
        "check_out": str(TODAY + timedelta(days=offset + nights)),
    }


def test_health_and_ready(client):
    assert client.get("/health").json() == {"status": "ok"}
    assert client.get("/ready").status_code == 200
    assert "x-request-id" in client.get("/health").headers


def test_search_ranks_and_aggregates_availability(client, world):
    r = client.get("/search", params={"destination": world["city"], **stay(3)})
    assert r.status_code == 200
    body = r.json()
    assert body["total"] == 2
    assert {x["name"] for x in body["results"]} == {"cheap hotel", "lux hotel"}
    for x in body["results"]:
        assert D(x["score"]) > 0 and set(x["score_breakdown"]) >= {"rating", "price", "popularity"}


def test_sold_out_night_excludes_property(client, world):
    body = client.get("/search", params={"destination": world["city"], **stay(9, 3)}).json()
    assert [x["name"] for x in body["results"]] == ["cheap hotel"]


def test_filters_and_sorting(client, world):
    base = {"destination": world["city"], **stay(3)}
    asc = client.get("/search", params={**base, "sort": "price_asc"}).json()["results"]
    assert D(asc[0]["nightly_from"]) <= D(asc[1]["nightly_from"])
    pool = client.get("/search", params={**base, "amenities": ["pool"]}).json()["results"]
    assert [x["name"] for x in pool] == ["lux hotel"]
    stars = client.get("/search", params={**base, "min_stars": 4}).json()["results"]
    assert [x["name"] for x in stars] == ["lux hotel"]
    cheap = client.get("/search", params={**base, "max_price": "5000"}).json()["results"]
    assert [x["name"] for x in cheap] == ["cheap hotel"]


def test_invalid_search_inputs_rejected(client, world):
    assert client.get("/search", params={"check_in": str(TODAY), "check_out": str(TODAY)}).status_code == 422
    assert client.get("/search", params={**stay(1, 31)}).status_code == 422
    assert client.get("/search", params={**stay(1), "sort": "drop table"}).status_code == 422
    assert client.get("/search", params={**stay(1), "rooms": 0}).status_code == 422


def test_capacity_respected(client, world):
    body = client.get("/search", params={"destination": world["city"], **stay(3), "adults": 4}).json()
    assert body["total"] == 0  # max_occupancy 3, one room


def test_property_availability_with_season(client, world):
    pid = world["cheap"]["property"]
    r = client.get(f"/properties/{pid}/availability", params=stay(20, 1)).json()
    line = r["room_types"][0]["rate_plans"][0]["quote"]["lines"][0]
    assert line["seasonal_multiplier"] == "1.500"
    assert (
        client.get(
            "/properties/00000000-0000-0000-0000-000000000000/availability", params=stay(1)
        ).status_code
        == 404
    )


def test_pricing_quote_requires_internal_key(client, world):
    body = {"rate_plan_id": str(world["cheap"]["rate_plan"]), **stay(3), "adults": 2, "units": 1}
    assert client.post("/pricing/quote", json=body).status_code == 401
    r = client.post("/pricing/quote", json=body, headers=KEY)
    assert r.status_code == 200
    q = r.json()
    assert q["is_available"] and q["currency"] == "INR" and q["quote"]["nights"] == 2


def test_pricing_quote_capacity_error_is_422(client, world):
    body = {"rate_plan_id": str(world["cheap"]["rate_plan"]), **stay(3), "adults": 7, "units": 1}
    assert client.post("/pricing/quote", json=body, headers=KEY).status_code == 422


def test_cancellation_fee_endpoint(client):
    body = {
        "policy": "NON_REFUNDABLE",
        "total_amount": "1000.00",
        "first_night_total": "500.00",
        "check_in": str(TODAY + timedelta(days=30)),
    }
    r = client.post("/pricing/cancellation-fee", json=body, headers=KEY).json()
    assert r["fee"] == "1000.00" and r["refund"] == "0.00"


def test_recommendations_and_destinations(client, world):
    recs = client.get("/recommendations", params={"property_id": str(world["cheap"]["property"])}).json()
    assert recs[0]["name"] == "lux hotel" and recs[0]["reason"] == "Same destination"
    dests = client.get("/analytics/destinations").json()
    assert any(d["city"] == world["city"] and d["properties"] == 2 for d in dests)


def test_property_analytics(client, world):
    r = client.get(f"/internal/analytics/properties/{world['lux']['property']}", headers=KEY).json()
    assert r["room_nights_sold"] == 2 and D(r["occupancy_percent"]) > 0
