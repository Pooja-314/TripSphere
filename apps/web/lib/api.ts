'use client';
/** Browser API client: in-memory access token, one silent refresh on 401, typed errors. */
let accessToken: string | null = null;
let refreshing: Promise<boolean> | null = null;
export const setAccessToken = (t: string | null) => (accessToken = t);

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

async function refresh(): Promise<boolean> {
  refreshing ??= fetch('/api/auth/refresh', { method: 'POST', credentials: 'same-origin' })
    .then(async (r) => {
      if (!r.ok) return false;
      accessToken = (await r.json()).accessToken;
      return true;
    })
    .catch(() => false)
    .finally(() => setTimeout(() => (refreshing = null), 0));
  return refreshing;
}

type Opts = { method?: string; body?: unknown; idempotencyKey?: string; raw?: boolean };

export async function api<T = any>(path: string, opts: Opts = {}, retried = false): Promise<T> {
  const headers: Record<string, string> = {};
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  if (accessToken) headers.authorization = `Bearer ${accessToken}`;
  if (opts.idempotencyKey) headers['idempotency-key'] = opts.idempotencyKey;
  const res = await fetch(path, {
    method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'),
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    credentials: 'same-origin',
  });
  if (
    res.status === 401 &&
    !retried &&
    path.startsWith('/api/') &&
    !path.startsWith('/api/auth/') &&
    (await refresh())
  ) {
    return api<T>(path, opts, true);
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    const e = body.error ?? {};
    const msg =
      typeof body.detail === 'string'
        ? body.detail
        : Array.isArray(body.detail)
          ? body.detail.map((d: any) => d.msg).join('; ')
          : e.message;
    throw new ApiError(res.status, e.code ?? 'ERROR', msg ?? `Request failed (${res.status})`, e.details);
  }
  if (opts.raw) return res as unknown as T;
  return res.status === 204 ? (undefined as T) : res.json();
}

export const newKey = () => crypto.randomUUID();
export { refresh as tryRefresh };
