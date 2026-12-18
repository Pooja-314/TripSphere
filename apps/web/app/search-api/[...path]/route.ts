import { proxy } from '@/lib/proxy';

const SEARCH = process.env.SEARCH_INTERNAL_URL ?? 'http://localhost:8000';
type Ctx = { params: Promise<{ path: string[] }> };
// Read-only service: only GET is forwarded; /pricing and /internal stay private.
export async function GET(req: Request, { params }: Ctx) {
  const path = (await params).path;
  if (!['search', 'properties', 'recommendations', 'analytics'].includes(path[0] ?? ''))
    return new Response('Not found', { status: 404 });
  return proxy(req, `${SEARCH}/${path.join('/')}`);
}
export const dynamic = 'force-dynamic';
