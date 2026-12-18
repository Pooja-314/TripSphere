import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SearchForm } from '@/components/SearchForm';
import { Badge, Table } from '@/components/ui';
import { api, ApiError, setAccessToken } from '@/lib/api';
import { money, nights } from '@/lib/format';
import { guestSchema, searchSchema } from '@/lib/schemas';
import LoginPage from '@/app/login/page';
import { AuthProvider } from '@/lib/auth';

const push = (globalThis as any).__routerPush as ReturnType<typeof vi.fn>;
const wrap = (ui: React.ReactNode) =>
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AuthProvider>{ui}</AuthProvider>
    </QueryClientProvider>,
  );

beforeEach(() => push.mockReset());
afterEach(() => vi.unstubAllGlobals());

describe('SearchForm', () => {
  it('blocks check-out before check-in and shows the error', async () => {
    render(<SearchForm initial={{ checkIn: '2030-05-10', checkOut: '2030-05-09' }} />);
    await userEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Check-out must be after check-in');
    expect(push).not.toHaveBeenCalled();
  });

  it('navigates with validated params', async () => {
    render(<SearchForm initial={{ checkIn: '2030-05-10', checkOut: '2030-05-12' }} />);
    await userEvent.type(screen.getByLabelText('Destination'), 'Jaipur');
    await userEvent.click(screen.getByRole('button', { name: 'Search' }));
    expect(push).toHaveBeenCalledWith(expect.stringContaining('destination=Jaipur'));
    expect(push.mock.calls[0][0]).toContain('checkOut=2030-05-12');
  });
});

describe('Login page', () => {
  it('validates before calling the API and reports server errors', async () => {
    const fetchMock = vi.fn(async (url: string) =>
      url.includes('refresh')
        ? new Response('{}', { status: 401 })
        : new Response(
            JSON.stringify({
              error: { code: 'INVALID_CREDENTIALS', message: 'Email or password is incorrect' },
            }),
            { status: 401, headers: { 'content-type': 'application/json' } },
          ),
    );
    vi.stubGlobal('fetch', fetchMock);
    wrap(<LoginPage />);
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Enter a valid email')).toBeInTheDocument();
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes('/login'))).toHaveLength(0);
    await userEvent.type(screen.getByLabelText('Email'), 'a@example.test');
    await userEvent.type(screen.getByLabelText('Password'), 'whatever1');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('Email or password is incorrect')).toBeInTheDocument();
  });
});

describe('api client', () => {
  it('refreshes once on 401 and retries with the new token', async () => {
    setAccessToken('old');
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push(`${url} ${(init.headers as any)?.authorization ?? ''}`);
        if (url === '/api/auth/refresh')
          return new Response(JSON.stringify({ accessToken: 'new' }), { status: 200 });
        if ((init.headers as any).authorization === 'Bearer old') return new Response('{}', { status: 401 });
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      }),
    );
    expect(await api('/api/bookings')).toEqual({ ok: true });
    expect(calls).toEqual(['/api/bookings Bearer old', '/api/auth/refresh ', '/api/bookings Bearer new']);
  });

  it('surfaces structured API errors', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(JSON.stringify({ error: { code: 'SOLD_OUT', message: 'Not enough rooms' } }), {
            status: 409,
          }),
      ),
    );
    await expect(api('/api/holds', { body: {} })).rejects.toMatchObject({
      status: 409,
      code: 'SOLD_OUT',
    } satisfies Partial<ApiError>);
  });
});

describe('presentational pieces', () => {
  it('badge humanises status and table handles empty state', () => {
    render(
      <>
        <Badge value="PENDING_PAYMENT" />
        <Table rows={[]} cols={[['A', () => 'x']]} empty="Nothing" />
      </>,
    );
    expect(screen.getByText('Pending payment')).toBeInTheDocument();
    expect(screen.getByText('Nothing')).toBeInTheDocument();
  });

  it('formats money from decimal strings and counts nights', () => {
    expect(money('12345.50')).toMatch(/12,345\.5/);
    expect(money(null)).toBe('—');
    expect(nights('2030-01-30', '2030-02-02')).toBe(3);
  });

  it('schemas mirror server rules', () => {
    expect(
      searchSchema.safeParse({
        destination: '',
        checkIn: '2030-01-01',
        checkOut: '2030-01-02',
        adults: 1,
        children: 0,
        rooms: 2,
      }).success,
    ).toBe(false);
    expect(
      guestSchema.safeParse({ guestName: 'Al', guestEmail: 'al@example.test', guestPhone: '' }).success,
    ).toBe(true);
    expect(
      guestSchema.safeParse({ guestName: 'Al', guestEmail: 'al@example.test', guestPhone: 'abc' }).success,
    ).toBe(false);
  });
});
