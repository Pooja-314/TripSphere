'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { RequireRole } from '@/components/RequireRole';
import { Button, Card, ErrorBox, Input, Link, PageTitle, Spinner } from '@/components/ui';
import { api, ApiError, newKey } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { date, money } from '@/lib/format';
import { fieldErrors, guestSchema } from '@/lib/schemas';

const TOKENS: [string, string][] = [
  ['tok_success', 'Test card — approves'],
  ['tok_declined', 'Test card — declined'],
  ['tok_insufficient_funds', 'Test card — insufficient funds'],
  ['tok_timeout', 'Test card — provider times out (confirmed later by webhook)'],
];

function useCountdown(until?: string) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const left = until ? Math.max(0, Date.parse(until) - now) : 0;
  return {
    left,
    text: `${Math.floor(left / 60000)}:${String(Math.floor((left % 60000) / 1000)).padStart(2, '0')}`,
  };
}

function Checkout() {
  const { holdId } = useParams<{ holdId: string }>();
  const { user } = useAuth();
  const router = useRouter();
  const qc = useQueryClient();
  const hold = useQuery({ queryKey: ['hold', holdId], queryFn: () => api(`/api/holds/${holdId}`) });
  const [guest, setGuest] = useState({
    guestName: user?.fullName ?? '',
    guestEmail: user?.email ?? '',
    guestPhone: '',
    specialRequests: '',
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [token, setToken] = useState('tok_success');
  const [reservationId, setReservationId] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const bookingKey = useRef(newKey()); // stable across retries of the same submit
  const { left, text } = useCountdown(hold.data?.expiresAt);

  useEffect(() => {
    if (hold.data?.reservation) setReservationId(hold.data.reservation.id);
  }, [hold.data]);

  const create = useMutation({
    mutationFn: () =>
      api('/api/bookings', {
        body: {
          holdId,
          ...guest,
          guestPhone: guest.guestPhone || undefined,
          specialRequests: guest.specialRequests || undefined,
        },
        idempotencyKey: bookingKey.current,
      }),
    onSuccess: (r) => setReservationId(r.id),
  });
  const pay = useMutation({
    mutationFn: () =>
      api(`/api/bookings/${reservationId}/pay`, { body: { paymentToken: token }, idempotencyKey: newKey() }),
    onSuccess: (r) => {
      qc.invalidateQueries({ queryKey: ['notifications'] });
      if (r.reservation.status === 'CONFIRMED') router.push(`/bookings/${reservationId}?confirmed=1`);
      else if (r.payment.status === 'PENDING') setPending(true);
    },
  });

  // Provider timed out: poll until the webhook settles the payment.
  useQuery({
    queryKey: ['poll', reservationId],
    enabled: pending && !!reservationId,
    refetchInterval: 2000,
    queryFn: async () => {
      const r = await api(`/api/bookings/${reservationId}`);
      if (r.status !== 'PENDING_PAYMENT' || !r.payments.some((p: any) => p.status === 'PENDING')) {
        setPending(false);
        if (r.status === 'CONFIRMED') router.push(`/bookings/${reservationId}?confirmed=1`);
      }
      return r;
    },
  });

  if (hold.isLoading) return <Spinner />;
  if (hold.error) return <ErrorBox error={hold.error} />;
  const h = hold.data;
  const q = h.quote;
  const expired = h.status !== 'ACTIVE' || left === 0;
  const lastPayment = pay.data?.payment;

  return (
    <div>
      <PageTitle title="Checkout" sub={`${h.roomType.property.name} · ${h.roomType.name} × ${h.units}`} />
      <div className="grid gap-6 lg:grid-cols-[1fr_360px]">
        <div className="space-y-6">
          <div
            role="timer"
            aria-live="polite"
            className={`rounded-xl px-4 py-3 text-sm font-medium ${expired ? 'bg-stone-200 text-stone-700' : left < 120_000 ? 'bg-coral/10 text-coral' : 'bg-sea/10 text-sea'}`}
          >
            {expired ? (
              <>
                This hold has expired and the room was released.{' '}
                <Link href={`/properties/${h.roomType.property.slug}`} className="underline">
                  Search again
                </Link>
              </>
            ) : (
              <>
                Room held for you: <strong>{text}</strong> remaining
              </>
            )}
          </div>

          {!reservationId ? (
            <Card>
              <h2 className="mb-4 text-xl font-semibold">1. Guest details</h2>
              <form
                className="grid gap-4 sm:grid-cols-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  const p = guestSchema.safeParse(guest);
                  if (!p.success) return setErrors(fieldErrors(p.error));
                  setErrors({});
                  create.mutate();
                }}
              >
                <Input
                  label="Lead guest name"
                  value={guest.guestName}
                  onChange={(e) => setGuest({ ...guest, guestName: e.target.value })}
                  error={errors.guestName}
                />
                <Input
                  label="Email"
                  type="email"
                  value={guest.guestEmail}
                  onChange={(e) => setGuest({ ...guest, guestEmail: e.target.value })}
                  error={errors.guestEmail}
                />
                <Input
                  label="Phone (optional)"
                  value={guest.guestPhone}
                  onChange={(e) => setGuest({ ...guest, guestPhone: e.target.value })}
                  error={errors.guestPhone}
                />
                <Input
                  label="Special requests (optional)"
                  value={guest.specialRequests}
                  onChange={(e) => setGuest({ ...guest, specialRequests: e.target.value })}
                />
                <div className="sm:col-span-2">
                  <ErrorBox error={create.error} />
                </div>
                <Button type="submit" disabled={expired} loading={create.isPending} className="sm:col-span-2">
                  Continue to payment
                </Button>
              </form>
            </Card>
          ) : (
            <Card>
              <h2 className="mb-1 text-xl font-semibold">2. Payment</h2>
              <p className="mb-4 text-xs text-ink-soft">
                Sandbox only — choose a test card outcome. No card numbers are collected and no money moves.
              </p>
              <fieldset className="space-y-2">
                <legend className="sr-only">Test card</legend>
                {TOKENS.map(([v, l]) => (
                  <label
                    key={v}
                    className={`flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 text-sm ${token === v ? 'border-sea bg-sea/5' : 'border-ink/10'}`}
                  >
                    <input
                      type="radio"
                      name="token"
                      value={v}
                      checked={token === v}
                      onChange={() => setToken(v)}
                      className="accent-sea"
                    />{' '}
                    {l}
                  </label>
                ))}
              </fieldset>
              {lastPayment?.status === 'FAILED' && (
                <p role="alert" className="mt-4 rounded-lg bg-coral/10 px-3 py-2 text-sm text-coral">
                  Payment declined ({lastPayment.failureReason}).{' '}
                  {pay.data.reservation.status === 'PAYMENT_FAILED'
                    ? 'Too many attempts — the room was released.'
                    : 'You can try again while your hold is active.'}
                </p>
              )}
              {pending && (
                <p role="status" className="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
                  Waiting for the payment provider to confirm… this page updates automatically.
                </p>
              )}
              <div className="mt-4">
                <ErrorBox
                  error={
                    pay.error instanceof ApiError && pay.error.code === 'HOLD_EXPIRED'
                      ? new Error('Your hold expired before payment.')
                      : pay.error
                  }
                />
              </div>
              <Button
                className="mt-4 w-full py-3"
                disabled={expired || pending || pay.data?.reservation.status === 'PAYMENT_FAILED'}
                loading={pay.isPending}
                onClick={() => pay.mutate()}
              >
                Pay {money(q.total)}
              </Button>
            </Card>
          )}
        </div>

        <Card className="h-fit space-y-3">
          <h2 className="text-lg font-semibold">Price details</h2>
          <p className="text-sm text-ink-soft">
            {date(h.checkIn)} → {date(h.checkOut)} · {h.adults} adult{h.adults > 1 && 's'}
          </p>
          <table className="w-full text-sm">
            <tbody>
              {q.lines.map((l: any) => (
                <tr key={l.date} className="border-b border-ink/5">
                  <td className="py-1.5">
                    {date(l.date)}
                    {Number(l.seasonal_multiplier) !== 1 && (
                      <span className="ml-1 text-xs text-coral">season ×{Number(l.seasonal_multiplier)}</span>
                    )}
                  </td>
                  <td className="py-1.5 text-right">{money(l.net)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <dl className="space-y-1 text-sm">
            <div className="flex justify-between">
              <dt>Room charges</dt>
              <dd>{money(q.subtotal)}</dd>
            </div>
            {Number(q.discount_total) > 0 && (
              <div className="flex justify-between text-emerald-700">
                <dt>Discounts</dt>
                <dd>−{money(q.discount_total)}</dd>
              </div>
            )}
            <div className="flex justify-between">
              <dt>GST</dt>
              <dd>{money(q.tax_total)}</dd>
            </div>
            <div className="flex justify-between border-t border-ink/10 pt-2 text-base font-semibold">
              <dt>Total</dt>
              <dd>{money(q.total)}</dd>
            </div>
          </dl>
          <p className="text-xs text-ink-soft">
            Rate plan: {h.ratePlan.name} · {h.ratePlan.cancellationPolicy.replace('_', '-').toLowerCase()}{' '}
            cancellation
          </p>
        </Card>
      </div>
    </div>
  );
}

export default function Page() {
  return (
    <RequireRole>
      <Checkout />
    </RequireRole>
  );
}
