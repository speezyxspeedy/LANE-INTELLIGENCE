import { expect, test } from '@playwright/test';

test('search, allocate, synchronize, check in and check out', async ({ page, browser }) => {
  await page.goto('/demo', { waitUntil: 'domcontentloaded' });
  const search = page.getByPlaceholder('Where do you want to go?');
  await expect(search).toBeVisible();
  await search.fill('Sitabuldi');
  await page.getByRole('option', { name: /Sitabuldi/ }).click();
  await page.getByRole('button', { name: 'Find Parking' }).click();
  const street = page.locator('.recommendation').filter({ has: page.getByRole('button', { name: 'Navigate' }) }).first();
  await expect(street.getByRole('heading')).toBeVisible();
  const name = await street.getByRole('heading').textContent();
  const second = await browser.newPage();
  await second.goto('/demo', { waitUntil: 'domcontentloaded' });
  const getZone = async () => second.evaluate(async selected => {
    const zones = await fetch('/api/sandbox/zones').then(response => response.json());
    return zones.find((zone: { zone: { name: string } }) => zone.zone.name === selected).occupied as number;
  }, name);
  const before = await getZone();
  await street.getByRole('button', { name: 'Navigate' }).click();
  await page.getByRole('button', { name: 'I have parked my car' }).click();
  await expect(page.getByRole('button', { name: 'Find my car' })).toBeVisible();
  await expect.poll(getZone).toBe(before + 1);
  await second.locator('.parking-icon').filter({ has: second.locator('span') }).first().waitFor();
  const marker = second.locator('.parking-icon[title=' + JSON.stringify(name) + ']');
  await marker.click();
  const capacity = await second.evaluate(async selected => {
    const zones = await fetch('/api/sandbox/zones').then(response => response.json());
    return zones.find((zone: { zone: { name: string } }) => zone.zone.name === selected).zone.capacity as number;
  }, name);
  await expect(second.getByText(`${capacity - before - 1} of ${capacity} spots estimated free now.`, { exact: false })).toBeVisible();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('button', { name: 'Find my car' })).toBeVisible();
  await page.getByRole('button', { name: 'Find my car' }).click();
  await expect(page.getByText('Walking route to your saved car.')).toBeVisible();
  await page.getByRole('button', { name: 'I am leaving' }).click();
  await expect.poll(getZone).toBe(before);
  await page.getByRole('link', { name: 'Activity' }).click();
  await expect(page.getByRole('heading', { name: 'Parking history' })).toBeVisible();
  await expect(page.getByRole('heading', { name: name! })).toBeVisible();
  await second.close();
});
test('runs a seeded experiment and exports the comparison', async ({ page }) => {
  await page.goto('/lab', { waitUntil: 'domcontentloaded' });
  await page.getByLabel('Vehicles', { exact: true }).selectOption('10');
  await page.getByRole('button', { name: 'Run experiment' }).click();
  await expect(page.getByRole('heading', { name: 'Algorithm comparison' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Reservation network' })).toBeVisible();
  await expect(page.getByRole('rowheader', { name: 'Complete LANE' })).toBeVisible();
  const downloaded = page.waitForEvent('download');
  await page.getByRole('button', { name: 'CSV' }).click();
  await expect((await downloaded).suggestedFilename()).toBe('lane-benchmark.csv');
});
