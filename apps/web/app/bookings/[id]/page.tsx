'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { RequireRole } from '@/components/RequireRole';
import { Badge, Button, Card, ErrorBox, Input, Link, PageTitle, Spinner, Table } from '@/components/ui';
import { api } from '@/lib/api';
import { date, dateTime, label, money } from '@/lib/format';

function Booking() {
  const { id } = useParams<{ id: string }>();
  const sp = useSearchParams();
  const qc = useQueryClient();
  const [reason, setReason] = useState('');
  const [confirming, setConfirming] = useState(false);
  const b = useQuery({ queryKey: ['booking', id], queryFn: () => api(`/api/bookings/${id}`) });
  const quote = useQuery({
    queryKey: ['cq', id],
    enabled: confirming,
    queryFn: () => api(`/api/bookings/${id}/cancellation-quote`, { method: 'POST' }),
  });
  const cancel = useMutation({
    mutationFn: () => api(`/api/bookings/${id}/cancel`, { body: { reason } }),
    onSuccess: () => {
      setConfirming(false);
      qc.invalidateQueries({ queryKey: ['booking', id] });
      qc.invalidateQueries({ queryKey: ['notifications'] });
    },
  });
  async function itinerary() {
    const res = await api<Response>(`/api/bookings/${id}/itinerary.ics`, { raw: true });
    const url = URL.createObjectURL(await res.blob());
    Object.assign(document.createElement('a'), { href: url, download: `${b.data.reference}.ics` }).click();
    URL.revokeObjectURL(url);
  }

  if (b.isLoading) return <Spinner />;
  if (b.error) return <ErrorBox error={b.error} />;
  const r = b.data;
  const canCancel = ['CONFIRMED', 'PENDING_PAYMENT'].includes(r.status);
  return (
    <div className="space-y-6">
      {sp.get('confirmed') && r.status === 'CONFIRMED' && (
        <div
          role="status"
          className="rounded-xl bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800"
        >
          You're booked! A confirmation has been sent to {r.guestEmail}.
        </div>
      )}
      <PageTitle
        title={r.property.name}
        sub={`Reference ${r.reference}`}
        action={<Badge value={r.status} />}
      />
      <div className="grid gap-6 lg:grid-cols-[1fr_340px]">
        <div className="space-y-6">
          <Card>
            <h2 className="mb-3 text-lg font-semibold">Itinerary</h2>
            <dl className="grid grid-cols-2 gap-3 text-sm">
              <div>
                <dt className="text-ink-soft">Check-in</dt>
                <dd className="font-medium">
                  {date(r.checkIn)} from {r.property.checkInTime}
                </dd>
              </div>
              <div>
                <dt className="text-ink-soft">Check-out</dt>
                <dd className="font-medium">{date(r.checkOut)}</dd>
              </div>
              <div>
                <dt className="text-ink-soft">Room</dt>
                <dd className="font-medium">
                  {r.roomType.name} × {r.units}
                </dd>
              </div>
              <div>
                <dt className="text-ink-soft">Guests</dt>
                <dd className="font-medium">
                  {r.adults} adults{r.children ? `, ${r.children} children` : ''}
                </dd>
              </div>
              <div>
                <dt className="text-ink-soft">Rate</dt>
                <dd className="font-medium">
                  {r.ratePlan.name} · {label(r.ratePlan.mealPlan)}
                </dd>
              </div>
              <div>
                <dt className="text-ink-soft">Address</dt>
                <dd className="font-medium">
                  {r.property.address}, {r.property.city}
                </dd>
              </div>
            </dl>
            <div className="mt-4 flex flex-wrap gap-2">
              {r.status === 'CONFIRMED' && (
                <Button variant="outline" onClick={itinerary}>
                  Add to calendar (.ics)
                </Button>
              )}
              {r.property.latitude && (
                <a
                  className="inline-flex items-center rounded-lg border border-ink/15 px-4 py-2 text-sm font-semibold hover:border-sea"
                  target="_blank"
                  rel="noreferrer"
                  href={`https://www.openstreetmap.org/?mlat=${r.property.latitude}&mlon=${r.property.longitude}#map=15/${r.property.latitude}/${r.property.longitude}`}
                >
                  Open map
                </a>
              )}
              {r.status === 'PENDING_PAYMENT' && r.hold.status === 'ACTIVE' && (
                <Link
                  href={`/checkout/${r.holdId}`}
                  className="inline-flex items-center rounded-lg bg-sea px-4 py-2 text-sm font-semibold text-white"
                >
                  Complete payment
                </Link>
              )}
            </div>
          </Card>
          <Card>
            <h2 className="mb-3 text-lg font-semibold">Payments & refunds</h2>
            <Table
              rows={r.payments}
              empty="No payment attempts."
              cols={[
                ['When', (p: any) => dateTime(p.createdAt)],
                ['Amount', (p: any) => money(p.amount)],
                ['Status', (p: any) => <Badge value={p.status} />],
                ['Note', (p: any) => p.failureReason ?? ''],
              ]}
            />
            {!!r.refunds.length && (
              <div className="mt-4">
                <Table
                  rows={r.refunds}
                  cols={[
                    ['Refund', (x: any) => money(x.amount)],
                    ['Fee kept', (x: any) => money(x.cancellationFee)],
                    ['Status', (x: any) => <Badge value={x.status} />],
                    ['Requested', (x: any) => dateTime(x.createdAt)],
                  ]}
                />
              </div>
            )}
          </Card>
        </div>
        <div className="space-y-4">
          <Card className="space-y-1 text-sm">
            <h2 className="mb-2 text-lg font-semibold">Total</h2>
            <div className="flex justify-between">
              <span>Room charges</span>
              <span>{money(r.subtotal)}</span>
            </div>
            {Number(r.discountTotal) > 0 && (
              <div className="flex justify-between text-emerald-700">
                <span>Discounts</span>
                <span>−{money(r.discountTotal)}</span>
              </div>
            )}
            <div className="flex justify-between">
              <span>GST</span>
              <span>{money(r.taxTotal)}</span>
            </div>
            <div className="flex justify-between border-t border-ink/10 pt-2 text-base font-semibold">
              <span>Total</span>
              <span>{money(r.totalAmount)}</span>
            </div>
            <p className="pt-2 text-xs text-ink-soft">Policy: {label(r.cancellationPolicy)}</p>
          </Card>
          {canCancel && (
            <Card className="space-y-3">
              <h2 className="text-lg font-semibold">Cancel booking</h2>
              {!confirming ? (
                <Button variant="outline" onClick={() => setConfirming(true)}>
                  Cancel this booking…
                </Button>
              ) : (
                <>
                  {quote.isLoading ? (
                    <Spinner label="Calculating fee" />
                  ) : (
                    quote.data && (
                      <p className="rounded-lg bg-sand px-3 py-2 text-sm">
                        Fee: <strong>{money(quote.data.fee)}</strong> · Refund:{' '}
                        <strong>{money(quote.data.refund)}</strong>
                        <br />
                        <span className="text-xs text-ink-soft">{quote.data.rule}</span>
                      </p>
                    )
                  )}
                  <Input
                    label="Reason"
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="e.g. change of plans"
                  />
                  <ErrorBox error={cancel.error} />
                  <div className="flex gap-2">
                    <Button
                      variant="danger"
                      disabled={reason.trim().length < 3}
                      loading={cancel.isPending}
                      onClick={() => cancel.mutate()}
                    >
                      Confirm cancellation
                    </Button>
                    <Button variant="ghost" onClick={() => setConfirming(false)}>
                      Keep booking
                    </Button>
                  </div>
                </>
              )}
            </Card>
          )}
        </div>
      </div>
    </div>
  );
}
export default function Page() {
  return (
    <RequireRole>
      <Suspense fallback={<Spinner />}>
        <Booking />
      </Suspense>
    </RequireRole>
  );
}
