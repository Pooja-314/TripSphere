'use client';
import Link from 'next/link';
import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes } from 'react';
import { useId } from 'react';
import { label as human } from '@/lib/format';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

export function Button({
  variant = 'primary',
  loading,
  className,
  children,
  ...p
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'ghost' | 'danger' | 'outline';
  loading?: boolean;
}) {
  return (
    <button
      {...p}
      disabled={p.disabled || loading}
      aria-busy={loading || undefined}
      className={cx(
        'inline-flex items-center justify-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold transition disabled:cursor-not-allowed disabled:opacity-50',
        variant === 'primary' && 'bg-sea text-white hover:bg-sea-dark',
        variant === 'outline' && 'border border-ink/15 bg-white text-ink hover:border-sea hover:text-sea',
        variant === 'ghost' && 'text-ink-soft hover:bg-ink/5',
        variant === 'danger' && 'bg-coral text-white hover:brightness-95',
        className,
      )}
    >
      {loading && (
        <span className="size-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" />
      )}
      {children}
    </button>
  );
}

export function Field({
  label,
  error,
  hint,
  children,
}: {
  label: string;
  error?: string;
  hint?: string;
  children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs font-semibold uppercase tracking-wide text-ink-soft">
        {label}
      </label>
      {children(id)}
      {hint && !error && <span className="text-xs text-ink-soft">{hint}</span>}
      {error && (
        <span role="alert" className="text-xs font-medium text-coral">
          {error}
        </span>
      )}
    </div>
  );
}

const control =
  'w-full rounded-lg border border-ink/15 bg-white px-3 py-2 text-sm outline-none transition focus:border-sea focus:ring-2 focus:ring-sea/20';
export const Input = ({
  label,
  error,
  hint,
  className,
  ...p
}: InputHTMLAttributes<HTMLInputElement> & { label: string; error?: string; hint?: string }) => (
  <Field label={label} error={error} hint={hint}>
    {(id) => <input id={id} aria-invalid={!!error} className={cx(control, className)} {...p} />}
  </Field>
);
export const Select = ({
  label,
  error,
  options,
  ...p
}: SelectHTMLAttributes<HTMLSelectElement> & {
  label: string;
  error?: string;
  options: (string | [string, string])[];
}) => (
  <Field label={label} error={error}>
    {(id) => (
      <select id={id} className={control} {...p}>
        {options.map((o) =>
          Array.isArray(o) ? (
            <option key={o[0]} value={o[0]}>
              {o[1]}
            </option>
          ) : (
            <option key={o} value={o}>
              {o === '' ? 'Any' : human(o)}
            </option>
          ),
        )}
      </select>
    )}
  </Field>
);

export const Card = ({ className, children }: { className?: string; children: ReactNode }) => (
  <div className={cx('rounded-2xl border border-ink/10 bg-white p-5 shadow-sm', className)}>{children}</div>
);

const tone: Record<string, string> = {
  CONFIRMED: 'bg-emerald-100 text-emerald-800',
  SUCCEEDED: 'bg-emerald-100 text-emerald-800',
  ACTIVE: 'bg-emerald-100 text-emerald-800',
  PENDING_PAYMENT: 'bg-amber-100 text-amber-800',
  PENDING: 'bg-amber-100 text-amber-800',
  PARTIALLY_REFUNDED: 'bg-sky-100 text-sky-800',
  REFUNDED: 'bg-sky-100 text-sky-800',
  CANCELLED: 'bg-stone-200 text-stone-700',
  EXPIRED: 'bg-stone-200 text-stone-700',
  INACTIVE: 'bg-stone-200 text-stone-700',
  RELEASED: 'bg-stone-200 text-stone-700',
  FAILED: 'bg-red-100 text-red-800',
  PAYMENT_FAILED: 'bg-red-100 text-red-800',
};
export const Badge = ({ value }: { value: string }) => (
  <span
    className={cx(
      'inline-block rounded-full px-2.5 py-0.5 text-xs font-semibold',
      tone[value] ?? 'bg-ink/5 text-ink-soft',
    )}
  >
    {human(value)}
  </span>
);

export const Spinner = ({ label = 'Loading' }: { label?: string }) => (
  <div role="status" className="flex items-center gap-2 py-8 text-sm text-ink-soft">
    <span className="size-4 animate-spin rounded-full border-2 border-sea border-t-transparent" /> {label}…
  </div>
);
export const ErrorBox = ({ error }: { error: unknown }) =>
  error ? (
    <div role="alert" className="rounded-lg border border-coral/30 bg-coral/5 px-4 py-3 text-sm text-coral">
      {(error as Error).message ?? 'Something went wrong'}
    </div>
  ) : null;
export const Empty = ({ children }: { children: ReactNode }) => (
  <p className="py-8 text-center text-sm text-ink-soft">{children}</p>
);

export function Table<T>({
  rows,
  cols,
  empty = 'Nothing here yet.',
}: {
  rows: T[] | undefined;
  cols: [string, (r: T) => ReactNode][];
  empty?: string;
}) {
  if (!rows?.length) return <Empty>{empty}</Empty>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead className="border-b border-ink/10 text-xs uppercase tracking-wide text-ink-soft">
          <tr>
            {cols.map(([h]) => (
              <th key={h} className="px-3 py-2 font-semibold">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b border-ink/5 last:border-0">
              {cols.map(([h, f]) => (
                <td key={h} className="px-3 py-2.5 align-top">
                  {f(r)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
}: {
  tabs: T[];
  value: T;
  onChange: (t: T) => void;
}) {
  return (
    <div role="tablist" className="flex flex-wrap gap-1 border-b border-ink/10">
      {tabs.map((t) => (
        <button
          key={t}
          role="tab"
          aria-selected={t === value}
          onClick={() => onChange(t)}
          className={cx(
            '-mb-px border-b-2 px-4 py-2 text-sm font-semibold transition',
            t === value ? 'border-sea text-sea' : 'border-transparent text-ink-soft hover:text-ink',
          )}
        >
          {t}
        </button>
      ))}
    </div>
  );
}

export const Stars = ({ n }: { n: number }) => (
  <span aria-label={`${n} star`} className="text-amber-500">
    {'★'.repeat(n)}
    <span className="text-ink/15">{'★'.repeat(5 - n)}</span>
  </span>
);
export const PageTitle = ({ title, sub, action }: { title: string; sub?: string; action?: ReactNode }) => (
  <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
    <div>
      <h1 className="text-3xl font-semibold">{title}</h1>
      {sub && <p className="mt-1 text-sm text-ink-soft">{sub}</p>}
    </div>
    {action}
  </div>
);
export { Link, cx };
