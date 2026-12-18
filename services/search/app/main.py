"""TripSphere search & pricing service (FastAPI, read-only on PostgreSQL)."""

from __future__ import annotations

import logging
import secrets
import uuid
from contextlib import asynccontextmanager
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from typing import Annotated, Literal

from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, model_validator

from . import search as svc
from .config import settings
from .db import cursor, pool
from .pricing import PricingError, cancellation_fee

log = logging.getLogger("tripsphere.search")
MAX_STAY_NIGHTS = 30


@asynccontextmanager
async def lifespan(_: FastAPI):
    pool.open()
    yield
    pool.close()  # graceful shutdown: drain connections


app = FastAPI(
    title="TripSphere Search & Pricing Service",
    version="1.0.0",
    description="Read-only search, availability aggregation, ranking, recommendations, analytics and the "
    "Decimal pricing engine. `/pricing/*` and `/internal/*` require the `X-Internal-Key` header.",
    lifespan=lifespan,
)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in settings.cors_origins.split(",")],
    allow_methods=["GET"],
    allow_headers=["*"],
)


@app.middleware("http")
async def request_id(request: Request, call_next):
    rid = request.headers.get("x-request-id") or str(uuid.uuid4())
    response = await call_next(request)
    response.headers["x-request-id"] = rid
    return response


@app.exception_handler(PricingError)
async def pricing_error(_: Request, exc: PricingError):
    return JSONResponse(status_code=422, content={"error": {"code": "PRICING_ERROR", "message": str(exc)}})


def internal(x_internal_key: str = Header(default="")):
    if not secrets.compare_digest(x_internal_key, settings.internal_api_key):
        raise HTTPException(401, "invalid internal key")


class StayQuery(BaseModel):
    check_in: date
    check_out: date
    adults: int = Field(2, ge=1, le=16)
    children: int = Field(0, ge=0, le=10)
    rooms: int = Field(1, ge=1, le=8)

    @model_validator(mode="after")
    def _dates(self):
        if self.check_out <= self.check_in:
            raise ValueError("check_out must be after check_in")
        if (self.check_out - self.check_in).days > MAX_STAY_NIGHTS:
            raise ValueError(f"stay cannot exceed {MAX_STAY_NIGHTS} nights")
        if self.check_in < date.today() - timedelta(days=1):  # 1-day slack for timezones ahead of UTC
            raise ValueError("check_in is in the past")
        return self


class SearchQuery(StayQuery):
    destination: str = Field("", max_length=80)
    min_price: Decimal | None = Field(None, ge=0)
    max_price: Decimal | None = Field(None, ge=0)
    min_stars: int = Field(0, ge=0, le=5)
    amenities: list[str] = Field(default_factory=list)
    sort: Literal["relevance", "price_asc", "price_desc", "rating", "stars"] = "relevance"
    page: int = Field(1, ge=1)
    page_size: int = Field(12, ge=1, le=50)


class QuoteRequest(BaseModel):
    rate_plan_id: uuid.UUID
    check_in: date
    check_out: date
    adults: int = Field(ge=1, le=16)
    children: int = Field(0, ge=0, le=10)
    units: int = Field(1, ge=1, le=8)

    @model_validator(mode="after")
    def _dates(self):
        if self.check_out <= self.check_in or (self.check_out - self.check_in).days > MAX_STAY_NIGHTS:
            raise ValueError("invalid stay length")
        return self


class CancellationRequest(BaseModel):
    policy: Literal["FLEXIBLE", "MODERATE", "NON_REFUNDABLE"]
    total_amount: Decimal = Field(ge=0, decimal_places=2)
    first_night_total: Decimal = Field(ge=0, decimal_places=2)
    check_in: date
    check_in_time: str = Field("14:00", pattern=r"^([01]\d|2[0-3]):[0-5]\d$")
    timezone: str = "Asia/Kolkata"
    cancelled_at: datetime | None = None


@app.get("/health")
def health():
    return {"status": "ok"}


@app.get("/ready")
def ready():
    try:
        with cursor() as cur:
            cur.execute("SELECT 1")
        return {"status": "ready"}
    except Exception as e:  # noqa: BLE001 - readiness must report, not raise
        log.warning("readiness failed: %s", e)
        return JSONResponse(status_code=503, content={"status": "unavailable"})


@app.get("/search")
def search(q: Annotated[SearchQuery, Query()]):
    with cursor() as cur:
        return svc.search(cur, q)


@app.get("/properties/{property_id}/availability")
def availability(property_id: uuid.UUID, q: Annotated[StayQuery, Query()]):
    with cursor() as cur:
        res = svc.property_availability(
            cur, str(property_id), q.check_in, q.check_out, q.adults, q.children, q.rooms
        )
    if res is None:
        raise HTTPException(404, "property not found")
    return res


@app.get("/recommendations")
def recommendations(property_id: uuid.UUID | None = None, limit: int = Query(6, ge=1, le=20)):
    with cursor() as cur:
        return svc.recommendations(cur, str(property_id) if property_id else None, None, limit)


@app.get("/analytics/destinations")
def destinations():
    with cursor() as cur:
        return svc.destination_analytics(cur)


@app.post("/pricing/quote", dependencies=[Depends(internal)])
def pricing_quote(body: QuoteRequest):
    with cursor() as cur:
        res = svc.quote_for_plan(
            cur, str(body.rate_plan_id), body.check_in, body.check_out, body.adults, body.children, body.units
        )
    if res is None:
        raise HTTPException(404, "rate plan not found")
    return res


@app.post("/pricing/cancellation-fee", dependencies=[Depends(internal)])
def pricing_cancellation(body: CancellationRequest):
    return cancellation_fee(
        body.policy,
        body.total_amount,
        body.first_night_total,
        body.check_in,
        body.check_in_time,
        body.timezone,
        body.cancelled_at or datetime.now(UTC),
    )


@app.get("/internal/recommendations/users/{user_id}", dependencies=[Depends(internal)])
def user_recommendations(user_id: uuid.UUID, limit: int = Query(6, ge=1, le=20)):
    with cursor() as cur:
        return svc.recommendations(cur, None, str(user_id), limit)


@app.get("/internal/analytics/properties/{property_id}", dependencies=[Depends(internal)])
def property_analytics(property_id: uuid.UUID, days: int = Query(30, ge=1, le=365)):
    start = date.today()
    with cursor() as cur:
        return svc.property_analytics(
            cur, str(property_id), start - timedelta(days=days), start + timedelta(days=days)
        )
