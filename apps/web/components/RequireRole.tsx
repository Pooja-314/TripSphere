'use client';
import { useRouter } from 'next/navigation';
import { useEffect, type ReactNode } from 'react';
import { useAuth, type Role } from '@/lib/auth';
import { Spinner } from './ui';

/** UX guard only — every API route enforces the same roles server-side. */
export function RequireRole({ roles, children }: { roles?: Role[]; children: ReactNode }) {
  const { user, ready } = useAuth();
  const router = useRouter();
  useEffect(() => {
    if (ready && !user)
      router.replace(`/login?next=${encodeURIComponent(location.pathname + location.search)}`);
  }, [ready, user, router]);
  if (!ready || !user) return <Spinner label="Checking your session" />;
  if (roles && !roles.includes(user.role))
    return (
      <p className="py-16 text-center text-ink-soft">
        This area is for {roles.map((r) => r.replace('_', ' ').toLowerCase()).join(' / ')} accounts.
      </p>
    );
  return <>{children}</>;
}
