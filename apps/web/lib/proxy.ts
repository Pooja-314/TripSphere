/** Same-origin reverse proxy so the refresh cookie stays first-party and upstream URLs are runtime config. */
const HOP = ['connection', 'keep-alive', 'transfer-encoding', 'content-encoding', 'content-length', 'host'];

export async function proxy(req: Request, target: string) {
  const url = new URL(req.url);
  const headers = new Headers(req.headers);
  for (const h of HOP) headers.delete(h);
  // Next fills x-forwarded-for with the browser's IP; the API trusts one proxy hop (TRUST_PROXY=1) so
  // rate limits apply per end user instead of per web server.
  const fwd = req.headers.get('x-forwarded-for');
  if (fwd) headers.set('x-forwarded-for', fwd);
  const upstream = await fetch(`${target}${url.search}`, {
    method: req.method,
    headers,
    body: ['GET', 'HEAD'].includes(req.method) ? undefined : await req.arrayBuffer(),
    redirect: 'manual',
    signal: AbortSignal.timeout(15_000),
  }).catch(() => null);
  if (!upstream)
    return Response.json(
      { error: { code: 'UPSTREAM_UNAVAILABLE', message: 'Service unavailable' } },
      { status: 503 },
    );
  const out = new Headers(upstream.headers);
  for (const h of HOP) out.delete(h);
  return new Response(upstream.body, { status: upstream.status, headers: out });
}
