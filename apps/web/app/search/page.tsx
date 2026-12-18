'use client';
import { useQuery } from '@tanstack/react-query';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense } from 'react';
import { PropertyArt } from '@/components/PropertyArt';
import { defaultSearch, SearchForm } from '@/components/SearchForm';
import { Card, Empty, ErrorBox, Link, Select, Spinner, Stars } from '@/components/ui';
import { api } from '@/lib/api';
import { money, nights } from '@/lib/format';
import { searchResultSchema } from '@/lib/schemas';

const AMENITIES = ['wifi', 'pool', 'spa', 'breakfast', 'parking', 'gym', 'heritage', 'beach'];

function SearchPage() {
  const sp = useSearchParams();
  const router = useRouter();
  const d = defaultSearch();
  const q = {
    destination: sp.get('destination') ?? '',
    checkIn: sp.get('checkIn') ?? d.checkIn,
    checkOut: sp.get('checkOut') ?? d.checkOut,
    adults: Number(sp.get('adults') ?? 2),
    children: Number(sp.get('children') ?? 0),
    rooms: Number(sp.get('rooms') ?? 1),
  };
  const sort = sp.get('sort') ?? 'relevance';
  const minStars = sp.get('min_stars') ?? '0';
  const maxPrice = sp.get('max_price') ?? '';
  const amenities = sp.getAll('amenities');
  const params = new URLSearchParams({
    destination: q.destination,
    check_in: q.checkIn,
    check_out: q.checkOut,
    adults: String(q.adults),
    children: String(q.children),
    rooms: String(q.rooms),
    sort,
    min_stars: minStars,
  });
  if (maxPrice) params.set('max_price', maxPrice);
  amenities.forEach((a) => params.append('amenities', a));

  const res = useQuery({
    queryKey: ['search', params.toString()],
    queryFn: async () => searchResultSchema.parse(await api(`/search-api/search?${params}`)),
  });
  const update = (k: string, v: string | string[]) => {
    const n = new URLSearchParams(sp.toString());
    n.delete(k);
    (Array.isArray(v) ? v : [v]).filter(Boolean).forEach((x) => n.append(k, x));
    router.replace(`/search?${n}`);
  };
  const stay = `checkIn=${q.checkIn}&checkOut=${q.checkOut}&adults=${q.adults}&rooms=${q.rooms}`;

  return (
    <div className="space-y-6">
      <Card>
        <SearchForm key={sp.toString()} initial={q} compact />
      </Card>
      <div className="grid gap-6 lg:grid-cols-[240px_1fr]">
        <aside className="space-y-5" aria-label="Filters">
          <Select
            label="Sort by"
            value={sort}
            onChange={(e) => update('sort', e.target.value)}
            options={[
              ['relevance', 'Best match'],
              ['price_asc', 'Price: low to high'],
              ['price_desc', 'Price: high to low'],
              ['rating', 'Guest rating'],
              ['stars', 'Star rating'],
            ]}
          />
          <Select
            label="Minimum stars"
            value={minStars}
            onChange={(e) => update('min_stars', e.target.value)}
            options={[
              ['0', 'Any'],
              ['3', '3+'],
              ['4', '4+'],
              ['5', '5'],
            ]}
          />
          <Select
            label="Max per night"
            value={maxPrice}
            onChange={(e) => update('max_price', e.target.value)}
            options={[
              ['', 'Any'],
              ['4000', '₹4,000'],
              ['7500', '₹7,500'],
              ['12000', '₹12,000'],
              ['20000', '₹20,000'],
            ]}
          />
          <fieldset>
            <legend className="mb-2 text-xs font-semibold uppercase tracking-wide text-ink-soft">
              Amenities
            </legend>
            {AMENITIES.map((a) => (
              <label key={a} className="flex items-center gap-2 py-0.5 text-sm capitalize">
                <input
                  type="checkbox"
                  checked={amenities.includes(a)}
                  onChange={(e) =>
                    update(
                      'amenities',
                      e.target.checked ? [...amenities, a] : amenities.filter((x) => x !== a),
                    )
                  }
                  className="accent-sea"
                />{' '}
                {a}
              </label>
            ))}
          </fieldset>
          <p className="text-xs text-ink-soft">
            “Best match” blends guest rating, price, recent bookings, review volume and room availability.
          </p>
        </aside>
        <section aria-live="polite">
          {res.isLoading ? (
            <Spinner label="Checking availability" />
          ) : res.error ? (
            <ErrorBox error={res.error} />
          ) : (
            <>
              <p className="mb-3 text-sm text-ink-soft">
                {res.data!.total} stays available · {nights(q.checkIn, q.checkOut)} nights
                {q.destination && ` in ${q.destination}`}
              </p>
              {!res.data!.results.length && (
                <Empty>No rooms left for these dates. Try different dates or fewer filters.</Empty>
              )}
              <div className="space-y-4">
                {res.data!.results.map((p) => (
                  <Link
                    key={p.id}
                    href={`/properties/${p.slug}?${stay}`}
                    className="group block"
                    data-testid="search-result"
                  >
                    <Card className="grid gap-4 p-0 transition group-hover:shadow-md sm:grid-cols-[220px_1fr_auto]">
                      <PropertyArt
                        seed={p.slug}
                        className="h-40 w-full rounded-t-2xl sm:h-full sm:rounded-l-2xl sm:rounded-tr-none"
                      />
                      <div className="p-4 sm:px-0">
                        <h3 className="text-xl font-semibold group-hover:text-sea">{p.name}</h3>
                        <p className="text-sm text-ink-soft">
                          {p.city}, {p.country} · <Stars n={p.star_rating} />
                        </p>
                        <p className="mt-2 text-sm">
                          <span className="rounded bg-sea px-1.5 py-0.5 text-xs font-bold text-white">
                            {p.guest_rating}
                          </span>{' '}
                          <span className="text-ink-soft">{p.review_count.toLocaleString()} reviews</span>
                        </p>
                        <p className="mt-2 text-xs capitalize text-ink-soft">{p.amenities.join(' · ')}</p>
                        <p className="mt-2 text-xs text-ink-soft">
                          Cheapest: {p.cheapest_room} — {p.cheapest_plan}
                        </p>
                      </div>
                      <div className="flex flex-col items-end justify-end p-4 text-right">
                        <p className="text-xs text-ink-soft">from</p>
                        <p className="text-2xl font-semibold">{money(p.nightly_from)}</p>
                        <p className="text-xs text-ink-soft">
                          per night · {money(p.total_from)} total incl. GST
                        </p>
                      </div>
                    </Card>
                  </Link>
                ))}
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}

export default function Page() {
  return (
    <Suspense fallback={<Spinner />}>
      <SearchPage />
    </Suspense>
  );
}
