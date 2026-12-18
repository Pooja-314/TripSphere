'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { Button, Card, ErrorBox, Input, Link } from '@/components/ui';
import { useAuth } from '@/lib/auth';
import { fieldErrors, registerSchema } from '@/lib/schemas';

export default function Register() {
  const { register } = useAuth();
  const router = useRouter();
  const [v, setV] = useState({ fullName: '', email: '', password: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const p = registerSchema.safeParse(v);
    if (!p.success) return setErrors(fieldErrors(p.error));
    setErrors({});
    setBusy(true);
    try {
      await register(v);
      router.push('/');
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Card className="mx-auto max-w-md">
      <h1 className="mb-6 text-2xl font-semibold">Create your account</h1>
      <form onSubmit={submit} className="space-y-4" noValidate>
        <Input
          label="Full name"
          autoComplete="name"
          value={v.fullName}
          onChange={(e) => setV({ ...v, fullName: e.target.value })}
          error={errors.fullName}
        />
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
          autoComplete="new-password"
          hint="10+ characters with upper, lower and a digit"
          value={v.password}
          onChange={(e) => setV({ ...v, password: e.target.value })}
          error={errors.password}
        />
        <ErrorBox error={error} />
        <Button type="submit" loading={busy} className="w-full">
          Create account
        </Button>
      </form>
      <p className="mt-4 text-sm text-ink-soft">
        Already registered?{' '}
        <Link href="/login" className="text-sea underline">
          Sign in
        </Link>
      </p>
    </Card>
  );
}
