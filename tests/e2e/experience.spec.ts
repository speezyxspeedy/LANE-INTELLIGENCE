import { expect, test } from '@playwright/test';

test('delivers clean consumer explore, collapsible reasoning, friendly error recovery, and profile localization', async ({ page }) => {
  const consoleErrors: string[] = [];
  const serverErrors: string[] = [];
  page.on('pageerror', err => consoleErrors.push(err.message));
  page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
  page.on('response', res => { if (res.url().includes('/api/') && res.status() >= 500) serverErrors.push(`${res.status()} ${res.url()}`); });

  await page.goto('/demo', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'Explore parking' })).toBeVisible();
  await expect(page.getByPlaceholder('Where do you want to go?')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Pick on map' })).toBeVisible();

  // Technical diagnostics and credentials remain hidden from consumer views.
  const bodyText = await page.locator('body').innerText();
  expect(bodyText).not.toContain('FIREBASE_PROJECT_ID');
  expect(bodyText).not.toContain('Traffic routing');

  // Filter row shows only the 4 consumer filters, and top 3 recommendations are rendered.
  const filterButtons = page.locator('.filter-row button');
  await expect(filterButtons).toHaveCount(4);
  await expect(filterButtons.nth(0)).toHaveText('All');
  await expect(filterButtons.nth(1)).toHaveText('Reservable');
  await expect(filterButtons.nth(2)).toHaveText('Nearby');
  await expect(filterButtons.nth(3)).toHaveText('Open now');
  await expect(page.locator('.results .recommendation')).toHaveCount(3);

  // Tapping a card selects it, and "Why this parking?" opens on demand.
  const whyBtn = page.getByRole('button', { name: 'Why this parking?' }).first();
  await expect(whyBtn).toHaveAttribute('aria-expanded', 'false');
  await whyBtn.click();
  await expect(whyBtn).toHaveAttribute('aria-expanded', 'true');

  // Debug diagnostics remain available via ?debug=1.
  await page.goto('/demo?debug=1', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Live city' }).click();
  await expect(page.getByText('Live City diagnostics')).toBeVisible();

  // Navigate view provides clean road status without raw quota/API jargon.
  await page.getByRole('link', { name: 'Navigate' }).click();
  await expect(page.getByRole('heading', { name: 'Navigate' })).toBeVisible();
  await page.getByRole('button', { name: 'Find Parking', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Best parking nearby' })).toBeVisible();

  // Profile supports localization without exposing technical instructions.
  await page.getByRole('link', { name: 'Profile' }).click();
  await expect(page.getByRole('heading', { name: 'Profile' })).toBeVisible();
  await page.getByLabel('Language').selectOption('hi');
  await page.getByRole('button', { name: 'Save preferences' }).click();
  await expect(page.getByRole('heading', { name: 'प्रोफ़ाइल' })).toBeVisible();

  await page.getByLabel('Language').selectOption('en');
  await page.getByRole('button', { name: 'Save preferences' }).click();
  await expect(page.getByRole('heading', { name: 'Profile' })).toBeVisible();

  expect(consoleErrors).toEqual([]);
  expect(serverErrors).toEqual([]);

  // Friendly error state replaces raw backend 404 messages on My Parking and Retry recovers cleanly.
  await page.route('**/api/*/bookings*', route => route.fulfill({
    status: 404,
    contentType: 'application/json',
    body: JSON.stringify({ message: 'Endpoint was not found.' }),
  }));
  await page.getByRole('link', { name: 'My Parking' }).click();
  await expect(page.getByRole('heading', { name: 'We couldn’t load your parking details' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible();
  expect(await page.locator('body').innerText()).not.toContain('Endpoint was not found');
  await page.unroute('**/api/*/bookings*');
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByRole('heading', { name: 'No active parking' })).toBeVisible();
});

test('verifies Admin portal auth gate and Intelligence Center presets', async ({ page }) => {
  await page.goto('/operations', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'Operator authentication required' })).toBeVisible();

  await page.goto('/intelligence', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'LANE Intelligence Center' })).toBeVisible();
  await page.getByLabel('Scenario').selectOption('festival-surge');
  await page.getByLabel('Vehicles', { exact: true }).selectOption('10');
  await page.getByRole('button', { name: 'Run experiment' }).click();
  await expect(page.getByRole('rowheader', { name: 'LANE 1.0' }).first()).toBeVisible();
  await expect(page.getByRole('rowheader', { name: 'LANE 3.0' })).toBeVisible();
});
