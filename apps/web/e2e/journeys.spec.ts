import { expect, test, type Page } from '@playwright/test';

const PASSWORD = 'TripSphere#2026';
const day = (n: number) => {
  const d = new Date(Date.now() + n * 86_400_000);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
// Spread runs over the calendar so repeated runs against one database don't exhaust a hotel.
const offset = 20 + (Math.floor(Date.now() / 1000) % 120);

async function login(page: Page, email: string) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
}

test('traveler: register, search, hold, declined then paid, itinerary, cancel with refund @mobile', async ({
  page,
}) => {
  const email = `e2e-${Date.now()}@example.test`;
  await page.goto('/register');
  await page.getByLabel('Full name').fill('Eve Endtoend');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('weak');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByText('At least 10 characters')).toBeVisible(); // client-side Zod validation
  await page.getByLabel('Password').fill('Str0ngPassword!');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: /Find the room/ })).toBeVisible();

  await page.goto(
    `/search?destination=Goa&checkIn=${day(offset)}&checkOut=${day(offset + 2)}&adults=2&children=0&rooms=1`,
  );
  await expect(page.getByTestId('search-result').first()).toBeVisible();
  await page.getByTestId('search-result').filter({ hasText: 'Azure Sands' }).click();
  await expect(page.getByRole('heading', { name: 'Azure Sands Beach Resort' })).toBeVisible();
  await page.getByRole('button', { name: 'Reserve' }).first().click();

  await expect(page.getByRole('timer')).toContainText('remaining');
  await page.getByRole('button', { name: 'Continue to payment' }).click();
  await page.getByLabel('Test card — declined').check();
  await page.getByRole('button', { name: /^Pay/ }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Payment declined' })).toBeVisible();
  await page.getByLabel('Test card — approves').check();
  await page.getByRole('button', { name: /^Pay/ }).click();

  await expect(page.getByText("You're booked!")).toBeVisible();
  await expect(page.getByText('Confirmed', { exact: true }).first()).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Add to calendar (.ics)' }).click();
  expect((await download).suggestedFilename()).toMatch(/^TS-.*\.ics$/);

  await page.getByRole('button', { name: 'Cancel this booking…' }).click();
  await expect(page.getByText(/Refund:/)).toBeVisible();
  await page.getByLabel('Reason').fill('E2E cancellation');
  await page.getByRole('button', { name: 'Confirm cancellation' }).click();
  await expect(page.getByText('Cancelled', { exact: true }).first()).toBeVisible();
  await expect(page.getByText('Succeeded').first()).toBeVisible(); // refund row

  await page.goto('/notifications');
  await expect(page.getByText(/Refund issued/)).toBeVisible();
});

test('anonymous users are sent to login from protected areas', async ({ page }) => {
  await page.goto('/admin');
  await expect(page).toHaveURL(/\/login\?next=%2Fadmin/);
});

test('traveler cannot see staff consoles (server enforces too)', async ({ page }) => {
  await login(page, 'traveler@tripsphere.test');
  await page.goto('/admin');
  await expect(page.getByText(/This area is for admin accounts/)).toBeVisible();
  const status = await page.evaluate(async () => (await fetch('/api/admin/users')).status);
  expect(status).toBe(401); // no bearer token on a raw fetch; with one it would be 403
});

test('property manager: analytics, inventory calendar and seasonal pricing', async ({ page }) => {
  await login(page, 'manager@tripsphere.test');
  await page.goto('/manager');
  await expect(page.getByText('Occupancy (±30 days)')).toBeVisible();
  await page.getByRole('tab', { name: 'Inventory' }).click();
  await expect(page.getByLabel('Inventory calendar')).toBeVisible();
  await page.getByRole('tab', { name: 'Seasons' }).click();
  const name = `E2E season ${Date.now() % 10000}`;
  await page.getByLabel('Name').fill(name);
  await page.getByRole('button', { name: 'Add season' }).click();
  await expect(page.getByRole('cell', { name })).toBeVisible();
  await page
    .getByRole('row', { name: new RegExp(name) })
    .getByRole('button', { name: 'Remove' })
    .click();
  await expect(page.getByRole('cell', { name })).toHaveCount(0);
});

test('support agent: look up a booking, verify caller, see audit trail', async ({ page }) => {
  await login(page, 'support@tripsphere.test');
  await page.goto('/support');
  await page.getByLabel('Guest email').first().fill('traveler@tripsphere.test');
  await page.getByRole('button', { name: 'Look up' }).click();
  const ref = page.getByRole('button', { name: /^TS-/ }).first();
  await expect(ref.or(page.getByText('No matching bookings.'))).toBeVisible();
  if (await ref.count()) {
    await ref.click();
    await expect(page.getByText('Audit history')).toBeVisible();
    await page.getByLabel('Guest name').fill('Wrong Person');
    await page.getByLabel('Guest email').nth(1).fill('nobody@example.test');
    await page.getByRole('button', { name: 'Verify' }).click();
    await expect(page.getByText(/do not disclose/)).toBeVisible();
  } else {
    await expect(page.getByText('No matching bookings.')).toBeVisible();
  }
});

test('admin: overview, users and audit log', async ({ page }) => {
  await login(page, 'admin@tripsphere.test');
  await page.goto('/admin');
  await expect(page.getByText('Confirmed revenue')).toBeVisible();
  await page.getByRole('tab', { name: 'Users' }).click();
  await expect(page.getByRole('cell', { name: 'traveler@tripsphere.test' })).toBeVisible();
  await page.getByRole('tab', { name: 'Audit log' }).click();
  await expect(page.getByText('auth.login').first()).toBeVisible();
});
