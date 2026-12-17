import { expect, test } from '@playwright/test';

test('renders interactive 3D landing hero, storytelling sections, and transitions smoothly to Explore', async ({ page }) => {
  test.setTimeout(60_000);
  const consoleErrors: string[] = [];
  const serverErrors: string[] = [];
  page.on('pageerror', err => consoleErrors.push(err.message));
  page.on('console', msg => { if (msg.type() === 'error') consoleErrors.push(msg.text()); });
  page.on('response', res => { if (res.url().includes('/api/') && res.status() >= 500) serverErrors.push(`${res.status()} ${res.url()}`); });

  await page.goto('/', { waitUntil: 'domcontentloaded' });

  // Verify hero typography, headline accent, CTAs, and 3D stage.
  await expect(page.getByRole('heading', { name: /Explore parking\./ })).toBeVisible({ timeout: 20000 });
  await expect(page.getByText('Park on time.')).toBeVisible();
  await expect(page.getByText('Find the right parking, avoid unnecessary traffic and manage your journey from start to finish.')).toBeVisible();

  // Verify Three.js WebGL canvas and interactive 3D markers mount inside the hero stage.
  await expect(page.locator('.hero-stage')).toBeVisible();
  await expect(page.locator('.hero-stage canvas[data-engine^="three.js"]')).toBeVisible();
  await expect(page.locator('.scene-marker').first()).toBeVisible();
  await expect(page.getByText('Sitabuldi Market')).toBeVisible();

  const heroCard = page.locator('.hero-float-card');

  // Test interactive scene switching across the 6-scene story sequence (Park -> 9 available, Session -> 60:00/59:59).
  await page.getByRole('tab', { name: 'Park' }).click();
  await expect(heroCard.getByText(/Slot|Garden Side Lane/).first()).toBeVisible();
  await page.getByRole('tab', { name: 'Session' }).click();
  await expect(heroCard.getByRole('heading', { name: 'Parking active' })).toBeVisible();
  await expect(heroCard.getByRole('timer')).toContainText(/60:00|59:5[6-9]/);
  await expect(heroCard.getByText('9 available')).toBeVisible();
  await heroCard.getByRole('button', { name: 'Extend parking' }).click();
  await page.getByRole('button', { name: 'Play' }).or(page.getByRole('button', { name: 'Pause' })).first().click();

  // Verify below-hero interactive storytelling sections.
  await expect(page.getByRole('heading', { name: 'One calm flow from search to parked car.' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Book only the exact window you need.' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Find your next parking spot.' })).toBeVisible();

  // Clicking Explore Parking opens the real Explore application seamlessly.
  await page.getByRole('button', { name: 'Explore Parking' }).first().click();
  await expect(page.getByRole('heading', { name: 'Explore parking' })).toBeVisible();
  await expect(page.getByPlaceholder('Where do you want to go?')).toBeVisible();

  expect(consoleErrors).toEqual([]);
  expect(serverErrors).toEqual([]);
});
