"""Integration fixtures: a writable connection seeds synthetic rows into the real test database;
the service itself reads through its read-only pool."""

import os
import uuid
from datetime import date, timedelta

import psycopg
import pytest

DB = os.environ.setdefault("DATABASE_URL", "postgresql://trip:trip@localhost:5432/tripsphere_test")
os.environ.setdefault("INTERNAL_API_KEY", "test-internal-key")

from fastapi.testclient import TestClient

from app.main import app

TODAY = date.today()


@pytest.fixture(scope="session")
def client():
    with TestClient(app) as c:
        yield c


@pytest.fixture(scope="session")
def world():
    """Two synthetic hotels in a unique test city; removed afterwards."""
    city = f"Testpur-{uuid.uuid4().hex[:6]}"
    ids = {"city": city}
    with psycopg.connect(DB, autocommit=True) as conn:
        mgr = conn.execute(
            "INSERT INTO users (id, email, password_hash, full_name, role, updated_at) VALUES "
            "(gen_random_uuid(), %s, 'x', 'Py Manager', 'PROPERTY_MANAGER', now()) RETURNING id",
            (f"py-{uuid.uuid4().hex[:8]}@example.test",),
        ).fetchone()[0]
        ids["manager"] = mgr
        for key, stars, rating, reviews, rate, rooms in (
            ("cheap", 3, "4.0", 20, "3000.00", 5),
            ("lux", 5, "4.8", 900, "9000.00", 2),
        ):
            pid = conn.execute(
                "INSERT INTO properties (id, manager_id, name, slug, description, city, country, address, "
                "star_rating, guest_rating, review_count, amenities, images, updated_at) VALUES "
                "(gen_random_uuid(), %s, %s, %s, 'test', %s, 'India', 'addr', %s, %s, %s, %s, '{}', now()) "
                "RETURNING id",
                (
                    mgr,
                    f"{key} hotel",
                    f"{key}-{city.lower()}",
                    city,
                    stars,
                    rating,
                    reviews,
                    ["wifi", "pool"] if key == "lux" else ["wifi"],
                ),
            ).fetchone()[0]
            rt = conn.execute(
                "INSERT INTO room_types (id, property_id, name, total_rooms, max_occupancy, amenities) "
                "VALUES (gen_random_uuid(), %s, 'Deluxe', %s, 3, '{}') RETURNING id",
                (pid, rooms),
            ).fetchone()[0]
            rp = conn.execute(
                "INSERT INTO rate_plans (id, room_type_id, code, name, base_rate, cancellation_policy) "
                "VALUES (gen_random_uuid(), %s, 'STD', 'Standard', %s, 'FLEXIBLE') RETURNING id",
                (rt, rate),
            ).fetchone()[0]
            for i in range(60):
                conn.execute(
                    "INSERT INTO room_inventory (id, room_type_id, date, total_units, updated_at) "
                    "VALUES (gen_random_uuid(), %s, %s, %s, now())",
                    (rt, TODAY + timedelta(days=i), rooms),
                )
            ids[key] = {"property": pid, "room_type": rt, "rate_plan": rp}
        # lux is sold out on day 10
        conn.execute(
            "UPDATE room_inventory SET booked_units = total_units WHERE room_type_id = %s AND date = %s",
            (ids["lux"]["room_type"], TODAY + timedelta(days=10)),
        )
        conn.execute(
            "INSERT INTO seasonal_rates (id, property_id, name, start_date, end_date, multiplier) "
            "VALUES (gen_random_uuid(), %s, 'Peak', %s, %s, 1.500)",
            (ids["cheap"]["property"], TODAY + timedelta(days=20), TODAY + timedelta(days=21)),
        )
    yield ids
    with psycopg.connect(DB, autocommit=True) as conn:
        conn.execute("DELETE FROM properties WHERE manager_id = %s", (ids["manager"],))
        conn.execute("DELETE FROM users WHERE id = %s", (ids["manager"],))
