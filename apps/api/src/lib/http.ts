import { AppError } from './errors.js';

export class UpstreamError extends Error {
  constructor(
    message: string,
    public status?: number,
    public body?: unknown,
  ) {
    super(message);
  }
}

/** Timeout + bounded retry with exponential backoff. Retries only network errors, timeouts and 5xx/429. */
export async function fetchJson<T>(
  url: string,
  init: RequestInit & { timeoutMs?: number; retries?: number } = {},
): Promise<T> {
  const { timeoutMs = 3000, retries = 2, ...rest } = init;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const res = await fetch(url, { ...rest, signal: AbortSignal.timeout(timeoutMs) });
      const body = res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text();
      if (res.ok) return body as T;
      lastErr = new UpstreamError(`${url} -> ${res.status}`, res.status, body);
      if (res.status < 500 && res.status !== 429) throw lastErr;
    } catch (e) {
      if (e instanceof UpstreamError && e.status && e.status < 500 && e.status !== 429) throw e;
      lastErr = e;
    }
    if (attempt < retries) await new Promise((r) => setTimeout(r, 200 * 2 ** attempt));
  }
  throw lastErr;
}

export const upstreamUnavailable = (service: string) =>
  new AppError(503, 'UPSTREAM_UNAVAILABLE', `${service} is temporarily unavailable, please retry`);
