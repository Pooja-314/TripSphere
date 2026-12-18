'use client';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { PropertyArt } from '@/components/PropertyArt';
import { RequireRole } from '@/components/RequireRole';
import { Badge, Card, Empty, ErrorBox, Link, PageTitle, Select, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { date, money } from '@/lib/format';

function Trips() {
  const [status, setStatus] = useState('');
  const q = useQuery({
    queryKey: ['bookings', status],
    queryFn: () => api<any[]>(`/api/bookings${status ? `?status=${status}` : ''}`),
  });
  return (
    <div>
      <PageTitle
        title="My trips"
        sub="Reservations, itineraries and refunds"
        action={
          <div className="w-48">
            <Select
              label="Status"
              value={status}
              onChange={(e) => setStatus(e.target.value)}
              options={['', 'CONFIRMED', 'PENDING_PAYMENT', 'CANCELLED', 'EXPIRED', 'PAYMENT_FAILED']}
            />
          </div>
        }
      />
      {q.isLoading ? <Spinner /> : <ErrorBox error={q.error} />}
      {q.data && !q.data.length && (
        <Empty>
          No trips yet.{' '}
          <Link href="/search" className="text-sea underline">
            Find a stay
          </Link>
        </Empty>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        {q.data?.map((b) => (
          <Link key={b.id} href={`/bookings/${b.id}`} className="group" data-testid="trip">
            <Card className="flex gap-4 p-3 transition group-hover:shadow-md">
              <PropertyArt seed={b.property.slug} className="h-24 w-32 shrink-0 rounded-xl" />
              <div className="min-w-0 flex-1">
                <div className="flex items-start justify-between gap-2">
                  <p className="truncate font-semibold group-hover:text-sea">{b.property.name}</p>
                  <Badge value={b.status} />
                </div>
                <p className="text-sm text-ink-soft">
                  {b.property.city} · {b.roomType.name}
                </p>
                <p className="text-sm">
                  {date(b.checkIn)} → {date(b.checkOut)}
                </p>
                <p className="text-xs text-ink-soft">
                  {b.reference} · {money(b.totalAmount)}
                </p>
              </div>
            </Card>
          </Link>
        ))}
      </div>
    </div>
  );
}
export default function Page() {
  return (
    <RequireRole>
      <Trips />
    </RequireRole>
  );
}
