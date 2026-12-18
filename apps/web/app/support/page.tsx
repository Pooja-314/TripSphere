'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { RequireRole } from '@/components/RequireRole';
import {
  Badge,
  Button,
  Card,
  ErrorBox,
  Input,
  PageTitle,
  Select,
  Spinner,
  Table,
  Tabs,
} from '@/components/ui';
import { api } from '@/lib/api';
import { date, dateTime, money } from '@/lib/format';

function BookingPanel({ id }: { id: string }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['support', 'booking', id],
    queryFn: () => api(`/api/support/bookings/${id}`),
  });
  const [verify, setVerify] = useState({ guestName: '', guestEmail: '' });
  const [cancel, setCancel] = useState({ reason: '', waiveFee: false });
  const v = useMutation({
    mutationFn: () => api(`/api/support/bookings/${id}/verify`, { body: verify }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['support', 'booking', id] }),
  });
  const c = useMutation({
    mutationFn: () => api(`/api/support/bookings/${id}/cancel`, { body: cancel }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['support'] }),
  });
  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} />;
  const r = q.data;
  return (
    <div className="space-y-4">
      <Card>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h2 className="text-xl font-semibold">{r.reference}</h2>
            <p className="text-sm text-ink-soft">
              {r.property.name} · {r.roomType.name} × {r.units} · {date(r.checkIn)} → {date(r.checkOut)}
            </p>
          </div>
          <Badge value={r.status} />
        </div>
        <p className="mt-2 text-sm">
          Account: {r.user.fullName} ({r.user.email}) · Total {money(r.totalAmount)} · Policy{' '}
          {r.cancellationPolicy}
        </p>
      </Card>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="space-y-3">
          <h3 className="font-semibold">Verify caller</h3>
          <Input
            label="Guest name"
            value={verify.guestName}
            onChange={(e) => setVerify({ ...verify, guestName: e.target.value })}
          />
          <Input
            label="Guest email"
            value={verify.guestEmail}
            onChange={(e) => setVerify({ ...verify, guestEmail: e.target.value })}
          />
          <Button variant="outline" loading={v.isPending} onClick={() => v.mutate()}>
            Verify
          </Button>
          {v.data && (
            <p
              role="status"
              className={`text-sm font-semibold ${v.data.verified ? 'text-emerald-700' : 'text-coral'}`}
            >
              {v.data.verified
                ? 'Identity verified'
                : 'Details do not match — do not disclose booking details'}
            </p>
          )}
        </Card>
        <Card className="space-y-3">
          <h3 className="font-semibold">Assisted cancellation</h3>
          <Input
            label="Reason"
            value={cancel.reason}
            onChange={(e) => setCancel({ ...cancel, reason: e.target.value })}
          />
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              className="accent-sea"
              checked={cancel.waiveFee}
              onChange={(e) => setCancel({ ...cancel, waiveFee: e.target.checked })}
            />{' '}
            Waive cancellation fee (full refund)
          </label>
          <ErrorBox error={c.error} />
          <Button
            variant="danger"
            disabled={!['CONFIRMED', 'PENDING_PAYMENT'].includes(r.status) || cancel.reason.length < 3}
            loading={c.isPending}
            onClick={() => c.mutate()}
          >
            Cancel booking
          </Button>
          {c.data && (
            <p className="text-sm">
              Fee {money(c.data.fee.fee)} · refund {money(c.data.fee.refund)} ({c.data.fee.rule})
            </p>
          )}
        </Card>
      </div>
      <Card>
        <h3 className="mb-2 font-semibold">Payments</h3>
        <Table
          rows={r.payments}
          cols={[
            ['When', (p: any) => dateTime(p.createdAt)],
            ['Amount', (p: any) => money(p.amount)],
            ['Status', (p: any) => <Badge value={p.status} />],
            ['Provider ref', (p: any) => <code className="text-xs">{p.providerRef}</code>],
            ['Reason', (p: any) => p.failureReason ?? ''],
          ]}
        />
      </Card>
      <Card>
        <h3 className="mb-2 font-semibold">Refunds</h3>
        <Table
          rows={r.refunds}
          empty="No refunds."
          cols={[
            ['Amount', (x: any) => money(x.amount)],
            ['Fee', (x: any) => money(x.cancellationFee)],
            ['Status', (x: any) => <Badge value={x.status} />],
            ['Attempts', (x: any) => x.attempts],
            ['Last error', (x: any) => x.lastError ?? ''],
          ]}
        />
      </Card>
      <Card>
        <h3 className="mb-2 font-semibold">Audit history</h3>
        <Table
          rows={r.auditTrail}
          cols={[
            ['When', (a: any) => dateTime(a.createdAt)],
            ['Action', (a: any) => <code className="text-xs">{a.action}</code>],
            ['Actor', (a: any) => (a.actor ? `${a.actor.email} (${a.actor.role})` : 'system')],
            [
              'Details',
              (a: any) => <code className="text-[11px] text-ink-soft">{JSON.stringify(a.metadata)}</code>,
            ],
          ]}
        />
      </Card>
    </div>
  );
}

function Lookup() {
  const [q, setQ] = useState({ reference: '', email: '' });
  const [sel, setSel] = useState<string | null>(null);
  const search = useMutation({
    mutationFn: () =>
      api<any[]>(`/api/support/bookings?${new URLSearchParams(Object.entries(q).filter(([, v]) => v))}`),
  });
  return (
    <div className="space-y-4">
      <Card className="grid gap-3 sm:grid-cols-3">
        <Input
          label="Booking reference"
          placeholder="TS-…"
          value={q.reference}
          onChange={(e) => setQ({ ...q, reference: e.target.value })}
        />
        <Input label="Guest email" value={q.email} onChange={(e) => setQ({ ...q, email: e.target.value })} />
        <div className="pt-5">
          <Button
            loading={search.isPending}
            disabled={!q.reference && !q.email}
            onClick={() => search.mutate()}
          >
            Look up
          </Button>
        </div>
      </Card>
      <ErrorBox error={search.error} />
      {search.data && (
        <Card>
          <Table
            rows={search.data}
            empty="No matching bookings."
            cols={[
              [
                'Ref',
                (r: any) => (
                  <button className="text-sea underline" onClick={() => setSel(r.id)}>
                    {r.reference}
                  </button>
                ),
              ],
              ['Guest', (r: any) => `${r.guestName} · ${r.guestEmail}`],
              ['Property', (r: any) => r.property.name],
              ['Stay', (r: any) => date(r.checkIn)],
              ['Status', (r: any) => <Badge value={r.status} />],
            ]}
          />
        </Card>
      )}
      {sel && <BookingPanel id={sel} />}
    </div>
  );
}

function Refunds() {
  const qc = useQueryClient();
  const [status, setStatus] = useState('');
  const q = useQuery({
    queryKey: ['support', 'refunds', status],
    queryFn: () => api<any[]>(`/api/support/refunds${status ? `?status=${status}` : ''}`),
  });
  const retry = useMutation({
    mutationFn: (id: string) => api(`/api/support/refunds/${id}/retry`, { method: 'POST' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['support', 'refunds'] }),
  });
  return (
    <div className="space-y-3">
      <div className="w-48">
        <Select
          label="Status"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          options={['', 'PENDING', 'SUCCEEDED', 'FAILED']}
        />
      </div>
      <ErrorBox error={retry.error} />
      {q.isLoading ? (
        <Spinner />
      ) : (
        <Table
          rows={q.data}
          empty="No refunds."
          cols={[
            ['Booking', (r: any) => r.reservation.reference],
            ['Guest', (r: any) => r.reservation.guestName],
            ['Amount', (r: any) => money(r.amount)],
            ['Status', (r: any) => <Badge value={r.status} />],
            ['Attempts', (r: any) => r.attempts],
            ['Last error', (r: any) => r.lastError ?? ''],
            [
              '',
              (r: any) =>
                r.status === 'FAILED' && (
                  <Button variant="outline" loading={retry.isPending} onClick={() => retry.mutate(r.id)}>
                    Retry
                  </Button>
                ),
            ],
          ]}
        />
      )}
    </div>
  );
}

function Support() {
  const [tab, setTab] = useState<'Booking lookup' | 'Refund tracking'>('Booking lookup');
  return (
    <div className="space-y-4">
      <PageTitle title="Support desk" sub="Every lookup and action is audit-logged" />
      <Tabs tabs={['Booking lookup', 'Refund tracking']} value={tab} onChange={setTab} />
      {tab === 'Booking lookup' ? <Lookup /> : <Refunds />}
    </div>
  );
}
export default function Page() {
  return (
    <RequireRole roles={['SUPPORT_AGENT', 'ADMIN']}>
      <Support />
    </RequireRole>
  );
}
