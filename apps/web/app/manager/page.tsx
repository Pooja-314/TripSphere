'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { RequireRole } from '@/components/RequireRole';
import {
  Badge,
  Button,
  Card,
  Empty,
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
import { date, isoDay, label, money } from '@/lib/format';

type Tab = 'Overview' | 'Rooms & rates' | 'Inventory' | 'Seasons' | 'Reservations';

function useInvalidate() {
  const qc = useQueryClient();
  return () => qc.invalidateQueries({ queryKey: ['mgr'] });
}

function NewProperty({ onDone }: { onDone: (id: string) => void }) {
  const inv = useInvalidate();
  const [v, setV] = useState({
    name: '',
    description: '',
    city: '',
    country: 'India',
    address: '',
    starRating: '3',
    amenities: 'wifi, breakfast',
    checkInTime: '14:00',
    timezone: 'Asia/Kolkata',
  });
  const m = useMutation({
    mutationFn: () =>
      api('/api/manager/properties', {
        body: {
          ...v,
          starRating: Number(v.starRating),
          amenities: v.amenities
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean),
        },
      }),
    onSuccess: (p) => {
      inv();
      onDone(p.id);
    },
  });
  const f = (k: keyof typeof v) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setV({ ...v, [k]: e.target.value });
  return (
    <Card className="space-y-3">
      <h2 className="text-lg font-semibold">New property</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <Input label="Name" value={v.name} onChange={f('name')} />
        <Select
          label="Stars"
          value={v.starRating}
          onChange={f('starRating')}
          options={[
            ['1', '1'],
            ['2', '2'],
            ['3', '3'],
            ['4', '4'],
            ['5', '5'],
          ]}
        />
        <Input label="City" value={v.city} onChange={f('city')} />
        <Input label="Country" value={v.country} onChange={f('country')} />
        <Input label="Address" value={v.address} onChange={f('address')} />
        <Input label="Timezone (IANA)" value={v.timezone} onChange={f('timezone')} />
        <Input label="Check-in time" value={v.checkInTime} onChange={f('checkInTime')} />
        <Input label="Amenities (comma separated)" value={v.amenities} onChange={f('amenities')} />
        <div className="sm:col-span-2">
          <Input label="Description" value={v.description} onChange={f('description')} />
        </div>
      </div>
      <ErrorBox error={m.error} />
      <Button loading={m.isPending} onClick={() => m.mutate()}>
        Create property
      </Button>
    </Card>
  );
}

function Overview({ p }: { p: any }) {
  const inv = useInvalidate();
  const a = useQuery({
    queryKey: ['mgr', 'analytics', p.id],
    queryFn: () => api(`/api/manager/properties/${p.id}/analytics?days=30`),
  });
  const toggle = useMutation({
    mutationFn: () =>
      api(`/api/manager/properties/${p.id}`, {
        method: 'PATCH',
        body: { status: p.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE' },
      }),
    onSuccess: inv,
  });
  const stats: [string, string][] = a.data
    ? [
        ['Occupancy (±30 days)', `${a.data.occupancy_percent}%`],
        ['Room-nights sold', `${a.data.room_nights_sold} / ${a.data.room_nights_available}`],
        ['Confirmed revenue', money(a.data.confirmed_revenue)],
        ['ADR', money(a.data.adr)],
        ['RevPAR', money(a.data.revpar)],
      ]
    : [];
  return (
    <div className="space-y-4">
      {a.isLoading ? <Spinner /> : <ErrorBox error={a.error} />}
      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {stats.map(([k, v]) => (
          <Card key={k} className="p-4">
            <p className="text-xs text-ink-soft">{k}</p>
            <p className="mt-1 text-xl font-semibold">{v}</p>
          </Card>
        ))}
      </div>
      {a.data && (
        <Table
          rows={Object.entries(a.data.reservations_by_status) as [string, any][]}
          cols={[
            ['Status', ([s]) => <Badge value={s} />],
            ['Reservations', ([, x]) => x.count],
            ['Value', ([, x]) => money(x.amount)],
          ]}
        />
      )}
      <div className="flex items-center gap-3 text-sm">
        Listing is <Badge value={p.status} />{' '}
        <Button variant="outline" loading={toggle.isPending} onClick={() => toggle.mutate()}>
          {p.status === 'ACTIVE' ? 'Hide from search' : 'Publish'}
        </Button>{' '}
        <Link href={`/properties/${p.slug}`} className="text-sea underline">
          View public page
        </Link>
      </div>
    </div>
  );
}

function RoomsRates({ p }: { p: any }) {
  const inv = useInvalidate();
  const [room, setRoom] = useState({
    name: '',
    totalRooms: '5',
    baseOccupancy: '2',
    maxOccupancy: '3',
    bedType: 'Queen',
    sizeSqm: '24',
  });
  const [plan, setPlan] = useState({
    roomTypeId: '',
    code: '',
    name: '',
    baseRate: '',
    discountPercent: '0',
    mealPlan: 'ROOM_ONLY',
    cancellationPolicy: 'FLEXIBLE',
  });
  const addRoom = useMutation({
    mutationFn: () =>
      api(`/api/manager/properties/${p.id}/room-types`, {
        body: {
          ...room,
          totalRooms: +room.totalRooms,
          baseOccupancy: +room.baseOccupancy,
          maxOccupancy: +room.maxOccupancy,
          sizeSqm: +room.sizeSqm,
        },
      }),
    onSuccess: () => {
      inv();
      setRoom({ ...room, name: '' });
    },
  });
  const addPlan = useMutation({
    mutationFn: () =>
      api(`/api/manager/room-types/${plan.roomTypeId}/rate-plans`, {
        body: {
          code: plan.code,
          name: plan.name,
          baseRate: plan.baseRate,
          discountPercent: plan.discountPercent,
          mealPlan: plan.mealPlan,
          cancellationPolicy: plan.cancellationPolicy,
        },
      }),
    onSuccess: () => {
      inv();
      setPlan({ ...plan, code: '', name: '', baseRate: '' });
    },
  });
  const togglePlan = useMutation({
    mutationFn: (rp: any) =>
      api(`/api/manager/rate-plans/${rp.id}`, { method: 'PATCH', body: { isActive: !rp.isActive } }),
    onSuccess: inv,
  });
  const updateRate = useMutation({
    mutationFn: ({ id, baseRate }: { id: string; baseRate: string }) =>
      api(`/api/manager/rate-plans/${id}`, { method: 'PATCH', body: { baseRate } }),
    onSuccess: inv,
  });
  return (
    <div className="space-y-4">
      {!p.roomTypes.length && <Empty>No room types yet.</Empty>}
      {p.roomTypes.map((rt: any) => (
        <Card key={rt.id}>
          <h3 className="text-lg font-semibold">
            {rt.name}{' '}
            <span className="text-sm font-normal text-ink-soft">
              · {rt.totalRooms} rooms · sleeps {rt.maxOccupancy}
            </span>
          </h3>
          <Table
            rows={rt.ratePlans}
            empty="No rate plans."
            cols={[
              ['Code', (r: any) => r.code],
              ['Name', (r: any) => r.name],
              [
                'Base rate',
                (r: any) => (
                  <form
                    className="flex gap-1"
                    onSubmit={(e) => {
                      e.preventDefault();
                      updateRate.mutate({
                        id: r.id,
                        baseRate: (e.currentTarget.elements.namedItem('rate') as HTMLInputElement).value,
                      });
                    }}
                  >
                    <input
                      name="rate"
                      defaultValue={r.baseRate}
                      aria-label={`Base rate for ${r.code}`}
                      className="w-24 rounded border border-ink/15 px-2 py-1 text-sm"
                    />
                    <button className="text-xs text-sea">Save</button>
                  </form>
                ),
              ],
              ['Discount', (r: any) => `${r.discountPercent}%`],
              ['Meals', (r: any) => label(r.mealPlan)],
              ['Policy', (r: any) => label(r.cancellationPolicy)],
              [
                '',
                (r: any) => (
                  <Button variant="ghost" onClick={() => togglePlan.mutate(r)}>
                    {r.isActive ? 'Disable' : 'Enable'}
                  </Button>
                ),
              ],
            ]}
          />
        </Card>
      ))}
      <ErrorBox error={updateRate.error ?? togglePlan.error} />
      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="space-y-3">
          <h3 className="font-semibold">Add room type</h3>
          <div className="grid grid-cols-2 gap-3">
            <Input
              label="Name"
              value={room.name}
              onChange={(e) => setRoom({ ...room, name: e.target.value })}
            />
            <Input
              label="Rooms"
              type="number"
              value={room.totalRooms}
              onChange={(e) => setRoom({ ...room, totalRooms: e.target.value })}
            />
            <Input
              label="Base occupancy"
              type="number"
              value={room.baseOccupancy}
              onChange={(e) => setRoom({ ...room, baseOccupancy: e.target.value })}
            />
            <Input
              label="Max occupancy"
              type="number"
              value={room.maxOccupancy}
              onChange={(e) => setRoom({ ...room, maxOccupancy: e.target.value })}
            />
          </div>
          <p className="text-xs text-ink-soft">Creates 180 days of inventory automatically.</p>
          <ErrorBox error={addRoom.error} />
          <Button loading={addRoom.isPending} onClick={() => addRoom.mutate()}>
            Add room type
          </Button>
        </Card>
        <Card className="space-y-3">
          <h3 className="font-semibold">Add rate plan</h3>
          <div className="grid grid-cols-2 gap-3">
            <Select
              label="Room type"
              value={plan.roomTypeId}
              onChange={(e) => setPlan({ ...plan, roomTypeId: e.target.value })}
              options={[['', 'Choose…'], ...p.roomTypes.map((r: any) => [r.id, r.name] as [string, string])]}
            />
            <Input
              label="Code"
              placeholder="FLEX"
              value={plan.code}
              onChange={(e) => setPlan({ ...plan, code: e.target.value.toUpperCase() })}
            />
            <Input
              label="Name"
              value={plan.name}
              onChange={(e) => setPlan({ ...plan, name: e.target.value })}
            />
            <Input
              label="Base rate (₹)"
              placeholder="4500.00"
              value={plan.baseRate}
              onChange={(e) => setPlan({ ...plan, baseRate: e.target.value })}
            />
            <Input
              label="Discount %"
              value={plan.discountPercent}
              onChange={(e) => setPlan({ ...plan, discountPercent: e.target.value })}
            />
            <Select
              label="Meals"
              value={plan.mealPlan}
              onChange={(e) => setPlan({ ...plan, mealPlan: e.target.value })}
              options={['ROOM_ONLY', 'BREAKFAST', 'HALF_BOARD']}
            />
            <Select
              label="Cancellation"
              value={plan.cancellationPolicy}
              onChange={(e) => setPlan({ ...plan, cancellationPolicy: e.target.value })}
              options={['FLEXIBLE', 'MODERATE', 'NON_REFUNDABLE']}
            />
          </div>
          <ErrorBox error={addPlan.error} />
          <Button disabled={!plan.roomTypeId} loading={addPlan.isPending} onClick={() => addPlan.mutate()}>
            Add rate plan
          </Button>
        </Card>
      </div>
    </div>
  );
}

function Inventory({ p }: { p: any }) {
  const qc = useQueryClient();
  const [rt, setRt] = useState(p.roomTypes[0]?.id ?? '');
  const [range, setRange] = useState({ from: isoDay(0), to: isoDay(21) });
  const [bulk, setBulk] = useState({ from: isoDay(0), to: isoDay(7), totalUnits: '' });
  const q = useQuery({
    queryKey: ['mgr', 'inv', rt, range],
    enabled: !!rt,
    queryFn: () => api<any[]>(`/api/manager/room-types/${rt}/inventory?from=${range.from}&to=${range.to}`),
  });
  const set = useMutation({
    mutationFn: () =>
      api(`/api/manager/room-types/${rt}/inventory`, {
        method: 'PUT',
        body: { ...bulk, totalUnits: Number(bulk.totalUnits) },
      }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['mgr', 'inv'] }),
  });
  if (!p.roomTypes.length) return <Empty>Add a room type first.</Empty>;
  const err = set.error as any;
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <Select
          label="Room type"
          value={rt}
          onChange={(e) => setRt(e.target.value)}
          options={p.roomTypes.map((r: any) => [r.id, r.name] as [string, string])}
        />
        <Input
          label="From"
          type="date"
          value={range.from}
          onChange={(e) => setRange({ ...range, from: e.target.value })}
        />
        <Input
          label="To"
          type="date"
          value={range.to}
          onChange={(e) => setRange({ ...range, to: e.target.value })}
        />
      </div>
      {q.isLoading ? (
        <Spinner />
      ) : (
        <div className="grid grid-cols-4 gap-2 sm:grid-cols-7" aria-label="Inventory calendar">
          {q.data?.map((d) => (
            <div
              key={d.date}
              className={`rounded-lg border p-2 text-xs ${d.available === 0 ? 'border-coral/40 bg-coral/5' : 'border-ink/10 bg-white'}`}
            >
              <p className="font-semibold">{date(d.date)}</p>
              <p>
                Free <strong>{d.available}</strong>/{d.totalUnits}
              </p>
              <p className="text-ink-soft">
                held {d.heldUnits} · booked {d.bookedUnits}
              </p>
            </div>
          ))}
        </div>
      )}
      <Card className="space-y-3">
        <h3 className="font-semibold">Set sellable rooms for a date range</h3>
        <div className="grid gap-3 sm:grid-cols-4">
          <Input
            label="From"
            type="date"
            value={bulk.from}
            onChange={(e) => setBulk({ ...bulk, from: e.target.value })}
          />
          <Input
            label="To (exclusive)"
            type="date"
            value={bulk.to}
            onChange={(e) => setBulk({ ...bulk, to: e.target.value })}
          />
          <Input
            label="Rooms"
            type="number"
            min={0}
            value={bulk.totalUnits}
            onChange={(e) => setBulk({ ...bulk, totalUnits: e.target.value })}
          />
          <div className="pt-5">
            <Button disabled={bulk.totalUnits === ''} loading={set.isPending} onClick={() => set.mutate()}>
              Apply
            </Button>
          </div>
        </div>
        {err?.code === 'INVENTORY_BELOW_COMMITTED' ? (
          <ErrorBox
            error={
              new Error(`Cannot go below rooms already held or booked on: ${err.details.dates.join(', ')}`)
            }
          />
        ) : (
          <ErrorBox error={set.error} />
        )}
        {set.isSuccess && (
          <p className="text-sm text-emerald-700">
            Updated {set.data.updated} nights, added {set.data.created}.
          </p>
        )}
      </Card>
    </div>
  );
}

function Seasons({ p }: { p: any }) {
  const inv = useInvalidate();
  const [s, setS] = useState({ name: '', startDate: isoDay(30), endDate: isoDay(37), multiplier: '1.200' });
  const add = useMutation({
    mutationFn: () => api(`/api/manager/properties/${p.id}/seasonal-rates`, { body: s }),
    onSuccess: () => {
      inv();
      setS({ ...s, name: '' });
    },
  });
  const del = useMutation({
    mutationFn: (id: string) => api(`/api/manager/seasonal-rates/${id}`, { method: 'DELETE' }),
    onSuccess: inv,
  });
  return (
    <div className="space-y-4">
      <Table
        rows={p.seasonalRates}
        empty="No seasonal pricing."
        cols={[
          ['Season', (x: any) => x.name],
          ['From', (x: any) => date(x.startDate)],
          ['To', (x: any) => date(x.endDate)],
          ['Multiplier', (x: any) => `×${Number(x.multiplier)}`],
          [
            '',
            (x: any) => (
              <Button variant="ghost" onClick={() => del.mutate(x.id)}>
                Remove
              </Button>
            ),
          ],
        ]}
      />
      <Card className="grid gap-3 sm:grid-cols-5">
        <Input label="Name" value={s.name} onChange={(e) => setS({ ...s, name: e.target.value })} />
        <Input
          label="Start"
          type="date"
          value={s.startDate}
          onChange={(e) => setS({ ...s, startDate: e.target.value })}
        />
        <Input
          label="End (inclusive)"
          type="date"
          value={s.endDate}
          onChange={(e) => setS({ ...s, endDate: e.target.value })}
        />
        <Input
          label="Multiplier"
          value={s.multiplier}
          onChange={(e) => setS({ ...s, multiplier: e.target.value })}
          hint="1.250 = +25%"
        />
        <div className="pt-5">
          <Button loading={add.isPending} onClick={() => add.mutate()}>
            Add season
          </Button>
        </div>
        <div className="sm:col-span-5">
          <ErrorBox error={add.error} />
        </div>
      </Card>
    </div>
  );
}

function Reservations({ p }: { p: any }) {
  const [status, setStatus] = useState('');
  const q = useQuery({
    queryKey: ['mgr', 'res', p.id, status],
    queryFn: () =>
      api<any[]>(`/api/manager/properties/${p.id}/reservations${status ? `?status=${status}` : ''}`),
  });
  return (
    <div className="space-y-3">
      <div className="w-56">
        <Select
          label="Status"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          options={['', 'CONFIRMED', 'PENDING_PAYMENT', 'CANCELLED', 'EXPIRED', 'PAYMENT_FAILED']}
        />
      </div>
      {q.isLoading ? (
        <Spinner />
      ) : (
        <Table
          rows={q.data}
          empty="No reservations."
          cols={[
            [
              'Ref',
              (r: any) => (
                <Link href={`/bookings/${r.id}`} className="text-sea underline">
                  {r.reference}
                </Link>
              ),
            ],
            ['Guest', (r: any) => r.guestName],
            ['Room', (r: any) => `${r.roomType.name} × ${r.units}`],
            ['Stay', (r: any) => `${date(r.checkIn)} → ${date(r.checkOut)}`],
            ['Total', (r: any) => money(r.totalAmount)],
            ['Status', (r: any) => <Badge value={r.status} />],
          ]}
        />
      )}
    </div>
  );
}

function Manager() {
  const q = useQuery({
    queryKey: ['mgr', 'properties'],
    queryFn: () => api<any[]>('/api/manager/properties'),
  });
  const [sel, setSel] = useState<string | 'new' | null>(null);
  const [tab, setTab] = useState<Tab>('Overview');
  if (q.isLoading) return <Spinner />;
  if (q.error) return <ErrorBox error={q.error} />;
  const current = q.data!.find((p) => p.id === (sel ?? q.data![0]?.id));
  return (
    <div>
      <PageTitle
        title="Property management"
        sub="Inventory, pricing and reservations"
        action={
          <Button variant="outline" onClick={() => setSel('new')}>
            + New property
          </Button>
        }
      />
      <div className="grid gap-6 lg:grid-cols-[240px_1fr]">
        <nav aria-label="Properties" className="space-y-1">
          {q.data!.map((p) => (
            <button
              key={p.id}
              onClick={() => {
                setSel(p.id);
                setTab('Overview');
              }}
              className={`block w-full rounded-lg px-3 py-2 text-left text-sm ${current?.id === p.id && sel !== 'new' ? 'bg-sea/10 font-semibold text-sea' : 'hover:bg-ink/5'}`}
            >
              {p.name}
              <span className="block text-xs font-normal text-ink-soft">
                {p.city} · {p._count.reservations} bookings
              </span>
            </button>
          ))}
        </nav>
        <section>
          {sel === 'new' || !current ? (
            <NewProperty onDone={(id) => setSel(id)} />
          ) : (
            <div className="space-y-4">
              <h2 className="text-2xl font-semibold">{current.name}</h2>
              <Tabs
                tabs={['Overview', 'Rooms & rates', 'Inventory', 'Seasons', 'Reservations'] as Tab[]}
                value={tab}
                onChange={setTab}
              />
              {tab === 'Overview' && <Overview p={current} />}
              {tab === 'Rooms & rates' && <RoomsRates p={current} />}
              {tab === 'Inventory' && <Inventory key={current.id} p={current} />}
              {tab === 'Seasons' && <Seasons p={current} />}
              {tab === 'Reservations' && <Reservations p={current} />}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}

export default function Page() {
  return (
    <RequireRole roles={['PROPERTY_MANAGER', 'ADMIN']}>
      <Manager />
    </RequireRole>
  );
}
