'use client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { PropertyArt } from '@/components/PropertyArt';
import { defaultSearch } from '@/components/SearchForm';
import { Badge, Button, Card, ErrorBox, Input, Link, Spinner, Stars } from '@/components/ui';
import { api, newKey } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { isoDay, label, money, nights } from '@/lib/format';

type Offer = {
  rate_plan_id: string;
  name: string;
  meal_plan?: string;
  cancellation_policy?: string;
  error?: string;
  quote?: { total: string; tax_total: string; discount_total: string; nights: number };
};
type RoomAvail = {
  room_type_id: string;
  name: string;
  description: string;
  bed_type: string;
  size_sqm: number;
  max_occupancy: number;
  available_units: number;
  is_available: boolean;
  amenities: string[];
  rate_plans: Offer[];
};

const POLICY: Record<string, string> = {
  FLEXIBLE: 'Free cancellation until 24h before check-in',
  MODERATE: 'Free until 7 days before; 50% after',
  NON_REFUNDABLE: 'Non-refundable — lowest price',
};

function Calendar({ roomTypeId, selected }: { roomTypeId: string; selected: [string, string] }) {
  const { data } = useQuery({
    queryKey: ['cal', roomTypeId],
    queryFn: () =>
      api<{ date: string; available: number; total: number }[]>(
        `/api/room-types/${roomTypeId}/calendar?from=${isoDay(0)}&days=28`,
      ),
  });
  if (!data) return null;
  return (
    <div
      className="mt-3 grid grid-cols-7 gap-1 text-center text-[10px]"
      aria-label="Availability for the next 4 weeks"
    >
      {data.map((d) => {
        const inStay = d.date >= selected[0] && d.date < selected[1];
        return (
          <div
            key={d.date}
            title={`${d.date}: ${d.available}/${d.total} free`}
            className={`rounded px-0.5 py-1 ${d.available === 0 ? 'bg-stone-200 text-stone-500 line-through' : d.available <= 2 ? 'bg-amber-100 text-amber-800' : 'bg-emerald-50 text-emerald-800'} ${inStay ? 'ring-2 ring-sea' : ''}`}
          >
            {Number(d.date.slice(8))}
            <br />
            {d.available}
          </div>
        );
      })}
    </div>
  );
}

function PropertyPage() {
  const { slug } = useParams<{ slug: string }>();
  const sp = useSearchParams();
  const router = useRouter();
  const { user } = useAuth();
  const d = defaultSearch();
  const [stay, setStay] = useState({
    checkIn: sp.get('checkIn') ?? d.checkIn,
    checkOut: sp.get('checkOut') ?? d.checkOut,
    adults: Number(sp.get('adults') ?? 2),
    rooms: Number(sp.get('rooms') ?? 1),
  });
  const valid = stay.checkOut > stay.checkIn && stay.adults >= stay.rooms;

  const prop = useQuery({ queryKey: ['property', slug], queryFn: () => api(`/api/properties/${slug}`) });
  const avail = useQuery({
    queryKey: ['avail', prop.data?.id, stay],
    enabled: !!prop.data && valid,
    queryFn: () =>
      api<{ room_types: RoomAvail[] }>(
        `/search-api/properties/${prop.data.id}/availability?check_in=${stay.checkIn}&check_out=${stay.checkOut}&adults=${stay.adults}&rooms=${stay.rooms}`,
      ),
  });
  const similar = useQuery({
    queryKey: ['similar', prop.data?.id],
    enabled: !!prop.data,
    queryFn: () => api<any[]>(`/search-api/recommendations?property_id=${prop.data.id}&limit=3`),
  });

  const reserve = useMutation({
    mutationFn: (ratePlanId: string) =>
      api('/api/holds', {
        body: {
          ratePlanId,
          checkIn: stay.checkIn,
          checkOut: stay.checkOut,
          adults: stay.adults,
          children: 0,
          units: stay.rooms,
        },
        idempotencyKey: newKey(),
      }),
    onSuccess: (hold) => router.push(`/checkout/${hold.id}`),
  });
  const choose = (ratePlanId: string) => {
    if (!user)
      return router.push(
        `/login?next=${encodeURIComponent(`/properties/${slug}?checkIn=${stay.checkIn}&checkOut=${stay.checkOut}&adults=${stay.adults}&rooms=${stay.rooms}`)}`,
      );
    reserve.mutate(ratePlanId);
  };

  if (prop.isLoading) return <Spinner />;
  if (prop.error) return <ErrorBox error={prop.error} />;
  const p = prop.data;
  return (
    <div className="space-y-8">
      <div className="relative h-56 overflow-hidden rounded-3xl md:h-72">
        <PropertyArt seed={p.slug} className="absolute inset-0 h-full w-full" />
        <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-ink/80 to-transparent p-6 text-white">
          <h1 className="text-3xl font-semibold md:text-4xl">{p.name}</h1>
          <p className="text-sm text-white/85">
            {p.address}, {p.city} · <Stars n={p.starRating} /> · {p.guestRating} (
            {p.reviewCount.toLocaleString()} reviews)
          </p>
        </div>
      </div>

      <div className="grid gap-8 lg:grid-cols-[1fr_320px]">
        <div className="space-y-6">
          <p className="text-ink-soft">{p.description}</p>
          <div className="flex flex-wrap gap-2">
            {p.amenities.map((a: string) => (
              <span key={a} className="rounded-full bg-sand px-3 py-1 text-xs font-medium capitalize">
                {a}
              </span>
            ))}
          </div>

          <h2 className="text-2xl font-semibold">Rooms for {nights(stay.checkIn, stay.checkOut)} nights</h2>
          <ErrorBox error={reserve.error} />
          {!valid ? (
            <ErrorBox error={new Error('Check-out must be after check-in and each room needs an adult.')} />
          ) : avail.isLoading ? (
            <Spinner label="Checking live availability" />
          ) : (
            <ErrorBox error={avail.error} />
          )}
          {avail.data?.room_types.map((rt) => (
            <Card key={rt.room_type_id}>
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  <h3 className="text-xl font-semibold">{rt.name}</h3>
                  <p className="text-sm text-ink-soft">
                    {rt.bed_type} bed · {rt.size_sqm} m² · sleeps {rt.max_occupancy}
                  </p>
                </div>
                {rt.is_available ? (
                  <span className="text-sm font-semibold text-emerald-700">{rt.available_units} left</span>
                ) : (
                  <Badge value="SOLD OUT" />
                )}
              </div>
              <div className="mt-4 divide-y divide-ink/5">
                {rt.rate_plans.map((o) => (
                  <div
                    key={o.rate_plan_id}
                    className="flex flex-wrap items-center justify-between gap-3 py-3"
                  >
                    <div>
                      <p className="font-medium">
                        {o.name}{' '}
                        {o.meal_plan && <span className="text-xs text-ink-soft">· {label(o.meal_plan)}</span>}
                      </p>
                      <p className="text-xs text-ink-soft">{o.error ?? POLICY[o.cancellation_policy!]}</p>
                    </div>
                    {o.quote && (
                      <div className="flex items-center gap-4">
                        <div className="text-right">
                          <p className="text-lg font-semibold">{money(o.quote.total)}</p>
                          <p className="text-xs text-ink-soft">
                            incl. {money(o.quote.tax_total)} GST
                            {Number(o.quote.discount_total) > 0 &&
                              ` · saves ${money(o.quote.discount_total)}`}
                          </p>
                        </div>
                        <Button
                          disabled={!rt.is_available}
                          loading={reserve.isPending && reserve.variables === o.rate_plan_id}
                          onClick={() => choose(o.rate_plan_id)}
                        >
                          Reserve
                        </Button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
              <Calendar roomTypeId={rt.room_type_id} selected={[stay.checkIn, stay.checkOut]} />
            </Card>
          ))}
        </div>

        <aside className="space-y-4">
          <Card className="sticky top-20 space-y-3">
            <h2 className="text-lg font-semibold">Your stay</h2>
            <Input
              label="Check-in"
              type="date"
              min={isoDay(0)}
              value={stay.checkIn}
              onChange={(e) => setStay({ ...stay, checkIn: e.target.value })}
            />
            <Input
              label="Check-out"
              type="date"
              min={stay.checkIn}
              value={stay.checkOut}
              onChange={(e) => setStay({ ...stay, checkOut: e.target.value })}
            />
            <div className="grid grid-cols-2 gap-2">
              <Input
                label="Adults"
                type="number"
                min={1}
                max={16}
                value={stay.adults}
                onChange={(e) => setStay({ ...stay, adults: Number(e.target.value) })}
              />
              <Input
                label="Rooms"
                type="number"
                min={1}
                max={8}
                value={stay.rooms}
                onChange={(e) => setStay({ ...stay, rooms: Number(e.target.value) })}
              />
            </div>
            <p className="text-xs text-ink-soft">
              Check-in from {p.checkInTime} ({p.timezone}). Reserving holds your room for 10 minutes.
            </p>
          </Card>
          {!!similar.data?.length && (
            <Card>
              <h2 className="mb-2 text-lg font-semibold">Similar stays</h2>
              {similar.data.map((s) => (
                <Link
                  key={s.id}
                  href={`/properties/${s.slug}?checkIn=${stay.checkIn}&checkOut=${stay.checkOut}`}
                  className="block py-1 text-sm hover:text-sea"
                >
                  {s.name} <span className="text-xs text-ink-soft">· {s.city}</span>
                </Link>
              ))}
            </Card>
          )}
        </aside>
      </div>
    </div>
  );
}

export default function Page() {
  return (
    <Suspense fallback={<Spinner />}>
      <PropertyPage />
    </Suspense>
  );
}
