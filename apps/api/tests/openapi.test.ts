import { describe, expect, it } from 'vitest';
import { createApp, openapi } from '../src/app.js';

/** Every Express route must be documented in openapi.yaml, and every documented path must exist. */
function routes(app: any): string[] {
  const out: string[] = [];
  const walk = (stack: any[], prefix: string) => {
    for (const layer of stack) {
      if (layer.route) {
        for (const m of Object.keys(layer.route.methods))
          out.push(`${m.toUpperCase()} ${prefix}${layer.route.path}`);
      } else if (layer.handle?.stack) {
        walk(layer.handle.stack, prefix + (layer.rawPath ?? ''));
      }
    }
  };
  walk(app.router.stack, '');
  return out;
}

describe('API documentation', () => {
  it('matches the implementation', () => {
    const documented = new Set(
      Object.entries(openapi.paths as Record<string, Record<string, unknown>>).flatMap(([p, ops]) =>
        Object.keys(ops)
          .filter((k) => ['get', 'post', 'put', 'patch', 'delete'].includes(k))
          .map((m) => `${m.toUpperCase()} ${p.replace(/\{(\w+)\}/g, ':$1')}`),
      ),
    );
    const implemented = routes(createApp()).filter((r) => r.includes('/api/') || /\/(health|ready)$/.test(r));
    expect(implemented.length).toBeGreaterThan(50);
    const undocumented = implemented.filter((r) => !documented.has(r));
    const ghost = [...documented].filter((d) => !implemented.includes(d));
    expect({ undocumented, ghost }).toEqual({ undocumented: [], ghost: [] });
  });
});
