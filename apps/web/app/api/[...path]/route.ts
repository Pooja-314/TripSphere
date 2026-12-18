import { proxy } from '@/lib/proxy';

const API = process.env.API_INTERNAL_URL ?? 'http://localhost:4000';
type Ctx = { params: Promise<{ path: string[] }> };
const handle = async (req: Request, { params }: Ctx) =>
  proxy(req, `${API}/api/${(await params).path.join('/')}`);
export { handle as GET, handle as POST, handle as PUT, handle as PATCH, handle as DELETE };
export const dynamic = 'force-dynamic';
