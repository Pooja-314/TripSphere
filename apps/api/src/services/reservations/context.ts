import type { Request } from 'express';

export type Ctx = Pick<Request, 'id' | 'user'>;
