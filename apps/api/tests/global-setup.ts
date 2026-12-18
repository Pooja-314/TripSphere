/** Starts the real FastAPI pricing service against the test database and wipes test data.
 *  Nothing is mocked: API tests exercise Express -> FastAPI -> PostgreSQL. */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';

const DB = process.env.TEST_DATABASE_URL ?? 'postgresql://trip:trip@localhost:5432/tripsphere_test';
let proc: ChildProcess | undefined;

export async function setup() {
  const c = new pg.Client({ connectionString: DB });
  await c.connect();
  const { rows } = await c.query(
    `SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename <> '_prisma_migrations'`,
  );
  if (rows.length) await c.query(`TRUNCATE ${rows.map((r) => `"${r.tablename}"`).join(', ')} CASCADE`);
  await c.end();

  if (process.env.TEST_PRICING_URL) return;
  const dir = resolve(import.meta.dirname, '../../../services/search');
  const venv = resolve(dir, '.venv/bin/python');
  proc = spawn(
    existsSync(venv) ? venv : (process.env.PYTHON ?? 'python3'),
    ['-m', 'uvicorn', 'app.main:app', '--port', '8011', '--host', '127.0.0.1'],
    {
      cwd: dir,
      env: { ...process.env, DATABASE_URL: DB, INTERNAL_API_KEY: 'test-internal-key' },
      stdio: 'inherit',
    },
  );
  for (let i = 0; i < 60; i++) {
    try {
      if ((await fetch('http://127.0.0.1:8011/health')).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('pricing service did not start');
}

export async function teardown() {
  proc?.kill('SIGTERM');
}
