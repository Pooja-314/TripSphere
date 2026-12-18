/** Client for the FastAPI pricing engine. Fails closed: no quote, no hold. */
import { config } from '../config.js';
import { AppError } from '../lib/errors.js';
import { fetchJson, UpstreamError, upstreamUnavailable } from '../lib/http.js';

export type QuoteLine = { date: string; total: string; net: string; tax: string };
export type Quote = {
  nights: number;
  subtotal: string;
  discount_total: string;
  tax_total: string;
  total: string;
  lines: QuoteLine[];
};
export type QuoteResult = {
  property_id: string;
  room_type_id: string;
  rate_plan_id: string;
  currency: string;
  timezone: string;
  check_in_time: string;
  cancellation_policy: 'FLEXIBLE' | 'MODERATE' | 'NON_REFUNDABLE';
  available_units: number;
  is_available: boolean;
  quote: Quote;
};
export type FeeResult = { fee: string; refund: string; rule: string; deadline_utc: string };

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  try {
    return await fetchJson<T>(`${config.PRICING_URL}${path}`, {
      ...init,
      headers: {
        'content-type': 'application/json',
        'x-internal-key': config.INTERNAL_API_KEY,
        ...init.headers,
      },
      timeoutMs: 3000,
      retries: 2,
    });
  } catch (e) {
    if (e instanceof UpstreamError && e.status === 422) {
      const b = e.body as any;
      throw new AppError(422, 'PRICING_REJECTED', b?.error?.message ?? 'Stay cannot be priced', b?.detail);
    }
    if (e instanceof UpstreamError && e.status === 404)
      throw new AppError(404, 'NOT_FOUND', 'Rate plan not found');
    throw upstreamUnavailable('Pricing service');
  }
}

export const pricing = {
  quote: (body: {
    rate_plan_id: string;
    check_in: string;
    check_out: string;
    adults: number;
    children: number;
    units: number;
  }) => call<QuoteResult>('/pricing/quote', { method: 'POST', body: JSON.stringify(body) }),
  cancellationFee: (body: {
    policy: string;
    total_amount: string;
    first_night_total: string;
    check_in: string;
    check_in_time: string;
    timezone: string;
    cancelled_at?: string;
  }) => call<FeeResult>('/pricing/cancellation-fee', { method: 'POST', body: JSON.stringify(body) }),
  userRecommendations: (userId: string) => call<unknown[]>(`/internal/recommendations/users/${userId}`),
  propertyAnalytics: (propertyId: string, days: number) =>
    call<unknown>(`/internal/analytics/properties/${propertyId}?days=${days}`),
};
