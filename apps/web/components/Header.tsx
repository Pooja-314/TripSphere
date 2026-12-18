'use client';
import { useQuery } from '@tanstack/react-query';
import { usePathname, useRouter } from 'next/navigation';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { cx, Link } from './ui';

export function Header() {
  const { user, logout } = useAuth();
  const router = useRouter();
  const path = usePathname();
  const { data } = useQuery({
    queryKey: ['notifications'],
    queryFn: () => api('/api/notifications'),
    enabled: !!user,
    refetchInterval: 30_000,
  });
  const links: [string, string][] = [['/search', 'Explore']];
  if (user) links.push(['/bookings', 'My trips']);
  if (user?.role === 'PROPERTY_MANAGER' || user?.role === 'ADMIN') links.push(['/manager', 'Properties']);
  if (user?.role === 'SUPPORT_AGENT' || user?.role === 'ADMIN') links.push(['/support', 'Support']);
  if (user?.role === 'ADMIN') links.push(['/admin', 'Admin']);
  return (
    <header className="sticky top-0 z-20 border-b border-ink/10 bg-white/85 backdrop-blur">
      <div className="mx-auto flex max-w-7xl items-center gap-6 px-4 py-3">
        <Link href="/" className="font-display text-xl font-semibold text-ink">
          <span className="text-sea">Trip</span>Sphere
        </Link>
        <nav aria-label="Main" className="flex flex-1 gap-1 overflow-x-auto">
          {links.map(([href, l]) => (
            <Link
              key={href}
              href={href}
              className={cx(
                'rounded-md px-3 py-1.5 text-sm font-medium',
                path.startsWith(href) ? 'bg-sea/10 text-sea' : 'text-ink-soft hover:text-ink',
              )}
            >
              {l}
            </Link>
          ))}
        </nav>
        {user ? (
          <div className="flex items-center gap-3">
            <Link
              href="/notifications"
              aria-label={`Notifications${data?.unread ? `, ${data.unread} unread` : ''}`}
              className="relative rounded-full p-2 text-ink-soft hover:bg-ink/5"
            >
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
              >
                <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0" />
              </svg>
              {!!data?.unread && (
                <span className="absolute -right-0.5 -top-0.5 rounded-full bg-coral px-1.5 text-[10px] font-bold text-white">
                  {data.unread}
                </span>
              )}
            </Link>
            <Link href="/profile" className="hidden text-sm font-medium sm:block">
              {user.fullName.split(' ')[0]}
            </Link>
            <button
              className="text-sm text-ink-soft hover:text-ink"
              onClick={async () => {
                await logout();
                router.push('/');
              }}
            >
              Sign out
            </button>
          </div>
        ) : (
          <div className="flex gap-2">
            <Link
              href="/login"
              className="rounded-md px-3 py-1.5 text-sm font-medium text-ink-soft hover:text-ink"
            >
              Sign in
            </Link>
            <Link
              href="/register"
              className="rounded-md bg-sea px-3 py-1.5 text-sm font-semibold text-white hover:bg-sea-dark"
            >
              Join
            </Link>
          </div>
        )}
      </div>
    </header>
  );
}
