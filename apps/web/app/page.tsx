'use client';
import { useQuery } from '@tanstack/react-query';
import { PropertyArt } from '@/components/PropertyArt';
import { defaultSearch, SearchForm } from '@/components/SearchForm';
import { Card, Link, Spinner } from '@/components/ui';
import { api } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { money } from '@/lib/format';

type Dest = {
  city: string;
  country: string;
  properties: number;
  from_rate: string;
  avg_rating: string;
  bookings_30d: number;
};

export default function Home() {
  const { user } = useAuth();
  const dests = useQuery({
    queryKey: ['destinations'],
    queryFn: () => api<Dest[]>('/search-api/analytics/destinations'),
  });
  const recs = useQuery({
    queryKey: ['recs'],
    queryFn: () => api<any[]>('/api/me/recommendations'),
    enabled: !!user,
  });
  const d = defaultSearch();
  return (
    <div className="space-y-14">
      <section className="relative overflow-hidden rounded-3xl bg-ink px-6 py-14 text-white md:px-12">
        <PropertyArt seed="tripsphere-hero" className="absolute inset-0 h-full w-full opacity-25" />
        <div className="relative max-w-3xl">
          <p className="text-sm font-semibold uppercase tracking-[0.2em] text-sand-deep">
            Stays across India
          </p>
          <h1 className="mt-3 text-4xl font-semibold leading-tight md:text-5xl">
            Find the room. Hold it. Book it — without the double-booking roulette.
          </h1>
          <p className="mt-4 max-w-xl text-white/75">
            Live availability, transparent GST-inclusive pricing and a 10-minute room hold while you check
            out.
          </p>
        </div>
        <div className="relative mt-8 rounded-2xl bg-white p-4 text-ink shadow-xl">
          <SearchForm />
        </div>
      </section>

      {user && !!recs.data?.length && (
        <section>
          <h2 className="mb-4 text-2xl font-semibold">Picked for you</h2>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {recs.data.slice(0, 3).map((p) => (
              <Link
                key={p.id}
                href={`/properties/${p.slug}?checkIn=${d.checkIn}&checkOut=${d.checkOut}`}
                className="group overflow-hidden rounded-2xl border border-ink/10 bg-white"
              >
                <PropertyArt seed={p.slug} className="h-32 w-full" />
                <div className="p-4">
                  <p className="font-semibold group-hover:text-sea">{p.name}</p>
                  <p className="text-xs text-ink-soft">
                    {p.city} · {p.reason}
                  </p>
                </div>
              </Link>
            ))}
          </div>
        </section>
      )}

      <section>
        <h2 className="mb-4 text-2xl font-semibold">Popular destinations</h2>
        {dests.isLoading ? (
          <Spinner />
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {dests.data?.map((x) => (
              <Link
                key={x.city}
                href={`/search?destination=${x.city}&checkIn=${d.checkIn}&checkOut=${d.checkOut}&adults=2&children=0&rooms=1`}
                className="group"
              >
                <Card className="overflow-hidden p-0 transition group-hover:-translate-y-0.5 group-hover:shadow-md">
                  <PropertyArt seed={x.city} className="h-28 w-full" />
                  <div className="p-4">
                    <p className="text-lg font-semibold">{x.city}</p>
                    <p className="text-xs text-ink-soft">
                      {x.properties} stays · ★ {x.avg_rating} · from {money(x.from_rate)}/night
                    </p>
                  </div>
                </Card>
              </Link>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
