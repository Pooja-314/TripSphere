'use client';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { isoDay } from '@/lib/format';
import { fieldErrors, searchSchema } from '@/lib/schemas';
import { Button, Input } from './ui';

export type SearchValues = {
  destination: string;
  checkIn: string;
  checkOut: string;
  adults: number;
  children: number;
  rooms: number;
};
export const defaultSearch = (): SearchValues => ({
  destination: '',
  checkIn: isoDay(7),
  checkOut: isoDay(9),
  adults: 2,
  children: 0,
  rooms: 1,
});

export function SearchForm({ initial, compact }: { initial?: Partial<SearchValues>; compact?: boolean }) {
  const router = useRouter();
  const [v, setV] = useState<SearchValues>({ ...defaultSearch(), ...initial });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (k: keyof SearchValues) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setV({ ...v, [k]: e.target.value });

  function submit(e: React.FormEvent) {
    e.preventDefault();
    const parsed = searchSchema.safeParse(v);
    if (!parsed.success) return setErrors(fieldErrors(parsed.error));
    setErrors({});
    router.push(
      `/search?${new URLSearchParams(Object.entries(parsed.data).map(([k, x]) => [k, String(x)]))}`,
    );
  }

  return (
    <form
      onSubmit={submit}
      noValidate
      aria-label="Search stays"
      className={`grid gap-3 ${compact ? 'grid-cols-2 md:grid-cols-7' : 'grid-cols-2 md:grid-cols-7'} items-start`}
    >
      <div className="col-span-2">
        <Input
          label="Destination"
          placeholder="Goa, Jaipur, Udaipur…"
          value={v.destination}
          onChange={set('destination')}
        />
      </div>
      <Input
        label="Check-in"
        type="date"
        min={isoDay(0)}
        value={v.checkIn}
        onChange={set('checkIn')}
        error={errors.checkIn}
      />
      <Input
        label="Check-out"
        type="date"
        min={v.checkIn}
        value={v.checkOut}
        onChange={set('checkOut')}
        error={errors.checkOut}
      />
      <Input
        label="Adults"
        type="number"
        min={1}
        max={16}
        value={v.adults}
        onChange={set('adults')}
        error={errors.adults}
      />
      <Input
        label="Rooms"
        type="number"
        min={1}
        max={8}
        value={v.rooms}
        onChange={set('rooms')}
        error={errors.rooms}
      />
      <div className="col-span-2 pt-5 md:col-span-1">
        <Button type="submit" className="w-full py-2.5">
          Search
        </Button>
      </div>
    </form>
  );
}
