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
  Link,
  PageTitle,
  Select,
  Spinner,
  Table,
  Tabs,
} from '@/components/ui';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { dateTime, label, money } from '@/lib/format';

type Tab =
  | 'Overview'
  | 'Users'
  | 'Properties'
  | 'Reservations'
  | 'Payments'
  | 'Refunds'
  | 'Audit log'
  | 'Integrations';
const ROLES = ['TRAVELER', 'PROPERTY_MANAGER', 'SUPPORT_AGENT', 'ADMIN'];

function Overview() {
  const q = useQuery({ queryKey: ['admin', 'analytics'], queryFn: () => api('/api/admin/analytics') });
  if (q.isLoading) return <Spinner />;
  const a = q.data;
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-4">
        {[
          ['Confirmed revenue', money(a.confirmedRevenue)],
          ['Active properties', a.activeProperties],
          ['Active holds', a.activeHolds],
          ['Unresolved failed jobs', a.unresolvedFailedJobs],
        ].map(([k, v]) => (
          <Card key={k} className="p-4">
            <p className="text-xs text-ink-soft">{k}</p>
            <p
              className={`mt-1 text-2xl font-semibold ${k.startsWith('Unresolved') && Number(v) > 0 ? 'text-coral' : ''}`}
            >
              {v}
            </p>
          </Card>
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-3">
        <Card>
          <h3 className="mb-2 font-semibold">Reservations</h3>
          <Table
            rows={a.reservationsByStatus}
            cols={[
              ['Status', (r: any) => <Badge value={r.status} />],
              ['Count', (r: any) => r._count],
              ['Value', (r: any) => money(r._sum.totalAmount)],
            ]}
          />
        </Card>
        <Card>
          <h3 className="mb-2 font-semibold">Payments</h3>
          <Table
            rows={a.paymentsByStatus}
            cols={[
              ['Status', (r: any) => <Badge value={r.status} />],
              ['Count', (r: any) => r._count],
              ['Amount', (r: any) => money(r._sum.amount)],
            ]}
          />
        </Card>
        <Card>
          <h3 className="mb-2 font-semibold">Users</h3>
          <Table
            rows={a.users}
            cols={[
              ['Role', (r: any) => label(r.role)],
              ['Count', (r: any) => r._count],
            ]}
          />
        </Card>
      </div>
    </div>
  );
}

function Users() {
  const qc = useQueryClient();
  const { user: me } = useAuth();
  const [search, setSearch] = useState('');
  const q = useQuery({
    queryKey: ['admin', 'users', search],
    queryFn: () => api(`/api/admin/users?q=${encodeURIComponent(search)}`),
  });
  const m = useMutation({
    mutationFn: ({ id, body }: { id: string; body: object }) =>
      api(`/api/admin/users/${id}`, { method: 'PATCH', body }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin', 'users'] }),
  });
  return (
    <div className="space-y-3">
      <div className="max-w-sm">
        <Input label="Search users" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      <ErrorBox error={m.error} />
      <Table
        rows={q.data?.items}
        cols={[
          ['Name', (u: any) => u.fullName],
          ['Email', (u: any) => u.email],
          [
            'Role',
            (u: any) => (
              <select
                aria-label={`Role for ${u.email}`}
                disabled={u.id === me?.id}
                value={u.role}
                onChange={(e) => m.mutate({ id: u.id, body: { role: e.target.value } })}
                className="rounded border border-ink/15 px-2 py-1 text-sm"
              >
                {ROLES.map((r) => (
                  <option key={r} value={r}>
                    {label(r)}
                  </option>
                ))}
              </select>
            ),
          ],
          ['Status', (u: any) => <Badge value={u.isActive ? 'ACTIVE' : 'INACTIVE'} />],
          [
            '',
            (u: any) =>
              u.id !== me?.id && (
                <Button
                  variant="ghost"
                  onClick={() => m.mutate({ id: u.id, body: { isActive: !u.isActive } })}
                >
                  {u.isActive ? 'Deactivate' : 'Activate'}
                </Button>
              ),
          ],
        ]}
      />
    </div>
  );
}

function Properties() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['admin', 'properties'],
    queryFn: () => api<any[]>('/api/admin/properties'),
  });
  const m = useMutation({
    mutationFn: (p: any) =>
      api(`/api/admin/properties/${p.id}`, {
        method: 'PATCH',
        body: { status: p.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE' },
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin', 'properties'] }),
  });
  return (
    <Table
      rows={q.data}
      cols={[
        [
          'Property',
          (p: any) => (
            <Link className="text-sea underline" href={`/properties/${p.slug}`}>
              {p.name}
            </Link>
          ),
        ],
        ['City', (p: any) => p.city],
        ['Manager', (p: any) => p.manager.email],
        ['Rooms types', (p: any) => p._count.roomTypes],
        ['Bookings', (p: any) => p._count.reservations],
        ['Source', (p: any) => p.externalRef ?? 'native'],
        ['Status', (p: any) => <Badge value={p.status} />],
        [
          '',
          (p: any) => (
            <Button variant="ghost" onClick={() => m.mutate(p)}>
              {p.status === 'ACTIVE' ? 'Suspend' : 'Activate'}
            </Button>
          ),
        ],
      ]}
    />
  );
}

function Listing({
  path,
  statuses,
  cols,
}: {
  path: string;
  statuses: string[];
  cols: [string, (r: any) => React.ReactNode][];
}) {
  const [status, setStatus] = useState('');
  const q = useQuery({
    queryKey: ['admin', path, status],
    queryFn: () => api(`/api/admin/${path}?take=100${status ? `&status=${status}` : ''}`),
  });
  return (
    <div className="space-y-3">
      <div className="flex items-end gap-4">
        <div className="w-52">
          <Select
            label="Status"
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            options={['', ...statuses]}
          />
        </div>
        <p className="pb-2 text-sm text-ink-soft">{q.data?.total ?? '…'} total</p>
      </div>
      {q.isLoading ? <Spinner /> : <Table rows={q.data?.items} cols={cols} />}
    </div>
  );
}

function Audit() {
  const [f, setF] = useState({ action: '', entityId: '' });
  const q = useQuery({
    queryKey: ['admin', 'audit', f],
    queryFn: () =>
      api(
        `/api/admin/audit-logs?take=100${f.action ? `&action=${f.action}` : ''}${f.entityId ? `&entityId=${f.entityId}` : ''}`,
      ),
  });
  return (
    <div className="space-y-3">
      <div className="grid max-w-xl gap-3 sm:grid-cols-2">
        <Input
          label="Action prefix"
          placeholder="reservation."
          value={f.action}
          onChange={(e) => setF({ ...f, action: e.target.value })}
        />
        <Input
          label="Entity id"
          value={f.entityId}
          onChange={(e) => setF({ ...f, entityId: e.target.value })}
        />
      </div>
      <Table
        rows={q.data?.items}
        cols={[
          ['When', (a: any) => dateTime(a.createdAt)],
          ['Action', (a: any) => <code className="text-xs">{a.action}</code>],
          ['Entity', (a: any) => `${a.entityType} ${a.entityId.slice(0, 8)}`],
          ['Actor', (a: any) => a.actor?.email ?? 'system'],
          ['Request', (a: any) => <code className="text-[11px]">{a.requestId?.slice(0, 8)}</code>],
        ]}
      />
    </div>
  );
}

function Integrations() {
  const managers = useQuery({
    queryKey: ['admin', 'managers'],
    queryFn: () => api('/api/admin/users?role=PROPERTY_MANAGER'),
  });
  const failed = useQuery({
    queryKey: ['admin', 'failed'],
    queryFn: () => api<any[]>('/api/admin/failed-jobs'),
  });
  const [managerId, setManagerId] = useState('');
  const sync = useMutation({
    mutationFn: () => api('/api/admin/integrations/supplier/sync', { body: { managerId } }),
  });
  return (
    <div className="space-y-4">
      <Card className="space-y-3">
        <h3 className="font-semibold">
          MockBeds supplier sync{' '}
          <span className="ml-2 rounded bg-amber-100 px-2 py-0.5 text-xs text-amber-800">
            simulated integration
          </span>
        </h3>
        <p className="text-sm text-ink-soft">
          Imports supplier hotels, room types, rates and 90 days of allotment. Re-running is idempotent and
          never overwrites nights that carry bookings.
        </p>
        <div className="flex items-end gap-3">
          <div className="w-72">
            <Select
              label="Assign to manager"
              value={managerId}
              onChange={(e) => setManagerId(e.target.value)}
              options={[
                ['', 'Choose…'],
                ...(managers.data?.items ?? []).map((m: any) => [m.id, m.email] as [string, string]),
              ]}
            />
          </div>
          <Button disabled={!managerId} loading={sync.isPending} onClick={() => sync.mutate()}>
            Sync now
          </Button>
        </div>
        <ErrorBox error={sync.error} />
        {sync.data && (
          <p className="text-sm text-emerald-700">
            Synced {sync.data.synced} properties from {sync.data.provider}.
          </p>
        )}
      </Card>
      <Card>
        <h3 className="mb-2 font-semibold">Dead-letter queue</h3>
        <Table
          rows={failed.data}
          empty="No failed jobs."
          cols={[
            ['When', (j: any) => dateTime(j.createdAt)],
            ['Queue', (j: any) => j.queue],
            ['Job', (j: any) => j.jobName],
            ['Attempts', (j: any) => j.attempts],
            ['Error', (j: any) => j.error],
          ]}
        />
      </Card>
    </div>
  );
}

function Admin() {
  const [tab, setTab] = useState<Tab>('Overview');
  return (
    <div className="space-y-4">
      <PageTitle title="Platform administration" />
      <Tabs
        tabs={
          [
            'Overview',
            'Users',
            'Properties',
            'Reservations',
            'Payments',
            'Refunds',
            'Audit log',
            'Integrations',
          ] as Tab[]
        }
        value={tab}
        onChange={setTab}
      />
      {tab === 'Overview' && <Overview />}
      {tab === 'Users' && <Users />}
      {tab === 'Properties' && <Properties />}
      {tab === 'Reservations' && (
        <Listing
          path="reservations"
          statuses={['PENDING_PAYMENT', 'CONFIRMED', 'CANCELLED', 'EXPIRED', 'PAYMENT_FAILED']}
          cols={[
            [
              'Ref',
              (r) => (
                <Link className="text-sea underline" href={`/bookings/${r.id}`}>
                  {r.reference}
                </Link>
              ),
            ],
            ['Property', (r) => r.property.name],
            ['Guest', (r) => r.guestName],
            ['Total', (r) => money(r.totalAmount)],
            ['Status', (r) => <Badge value={r.status} />],
            ['Created', (r) => dateTime(r.createdAt)],
          ]}
        />
      )}
      {tab === 'Payments' && (
        <Listing
          path="payments"
          statuses={['PENDING', 'SUCCEEDED', 'FAILED', 'REFUNDED', 'PARTIALLY_REFUNDED']}
          cols={[
            ['Booking', (p) => p.reservation.reference],
            ['Amount', (p) => money(p.amount)],
            ['Status', (p) => <Badge value={p.status} />],
            ['Provider', (p) => `${p.provider} ${p.providerRef ?? ''}`],
            ['Failure', (p) => p.failureReason ?? ''],
            ['When', (p) => dateTime(p.createdAt)],
          ]}
        />
      )}
      {tab === 'Refunds' && (
        <Listing
          path="refunds"
          statuses={['PENDING', 'SUCCEEDED', 'FAILED']}
          cols={[
            ['Booking', (r) => r.reservation.reference],
            ['Amount', (r) => money(r.amount)],
            ['Fee', (r) => money(r.cancellationFee)],
            ['Status', (r) => <Badge value={r.status} />],
            ['Attempts', (r) => r.attempts],
            ['When', (r) => dateTime(r.createdAt)],
          ]}
        />
      )}
      {tab === 'Audit log' && <Audit />}
      {tab === 'Integrations' && <Integrations />}
    </div>
  );
}
export default function Page() {
  return (
    <RequireRole roles={['ADMIN']}>
      <Admin />
    </RequireRole>
  );
}
