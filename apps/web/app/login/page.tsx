'use client';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { Button, Card, ErrorBox, Input, Link } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { fieldErrors, loginSchema } from '@/lib/schemas';

const DEMO = ['traveler', 'manager', 'support', 'admin'];

function Login() {
  const { login } = useAuth();
  const router = useRouter();
  const next = useSearchParams().get('next');
  const [v, setV] = useState({ email: '', password: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const p = loginSchema.safeParse(v);
    if (!p.success) return setErrors(fieldErrors(p.error));
    setErrors({});
    setBusy(true);
    try {
      const u = await login(v.email, v.password);
      const home = {
        TRAVELER: '/',
        PROPERTY_MANAGER: '/manager',
        SUPPORT_AGENT: '/support',
        ADMIN: '/admin',
      }[u.role];
      router.push(next && next.startsWith('/') && !next.startsWith('//') ? next : home);
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card className="mx-auto max-w-md">
      <h1 className="mb-6 text-2xl font-semibold">Sign in</h1>
      <form onSubmit={submit} className="space-y-4" noValidate>
        <Input
          label="Email"
          type="email"
          autoComplete="email"
          value={v.email}
          onChange={(e) => setV({ ...v, email: e.target.value })}
          error={errors.email}
        />
        <Input
          label="Password"
          type="password"
          autoComplete="current-password"
          value={v.password}
          onChange={(e) => setV({ ...v, password: e.target.value })}
          error={errors.password}
        />
        <ErrorBox error={error} />
        <Button type="submit" loading={busy} className="w-full">
          Sign in
        </Button>
      </form>
      <p className="mt-4 text-sm text-ink-soft">
        New here?{' '}
        <Link href="/register" className="text-sea underline">
          Create an account
        </Link>
      </p>
      <details className="mt-6 text-xs text-ink-soft">
        <summary className="cursor-pointer">Demo accounts (synthetic)</summary>
        <p className="mt-2">
          Password for all: <code>TripSphere#2026</code>
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          {DEMO.map((d) => (
            <button
              key={d}
              type="button"
              className="rounded border border-ink/15 px-2 py-1 hover:border-sea"
              onClick={() => setV({ email: `${d}@tripsphere.test`, password: 'TripSphere#2026' })}
            >
              {d}
            </button>
          ))}
        </div>
      </details>
    </Card>
  );
}
export default function Page() {
  return (
    <Suspense>
      <Login />
    </Suspense>
  );
}
