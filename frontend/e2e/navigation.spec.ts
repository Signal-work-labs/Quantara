import { test, expect, type Page } from '@playwright/test';

async function signedIn(page: Page) {
  await page.addInitScript(() => localStorage.setItem('quantara_user', JSON.stringify({ id: '1', email: 'analyst@quantara.com' })));
  await page.route('**/api/v1/**', route => route.fulfill({ json: {} }));
  await page.route('**/api/v1/watchlist/**', route => route.fulfill({ json: route.request().url().includes('alerts') ? { alerts: [], unread_count: 0 } : { items: [] } }));
  await page.route('**/api/v1/auth/refresh', route => route.fulfill({ json: { access_token: 'tok' } }));
}

test('the sidebar has six sections and opens the current one to its pages', async ({ page }) => {
  await signedIn(page);
  await page.goto('/insurance');
  const nav = page.getByRole('navigation', { name: 'Main' });
  for (const name of ['Home', 'Markets', 'Research', 'Portfolio', 'Plan', 'Chats']) await expect(nav.getByRole('link', { name, exact: true })).toBeVisible();
  // Only the current section lists its pages, and the current page is marked
  await expect(nav.getByRole('link', { name: 'Insurance cover' })).toHaveAttribute('aria-current', 'page');
  await expect(nav.getByRole('link', { name: 'Calculators' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Find stocks' })).toHaveCount(0);
  // Settings and Account are in the account menu, not the sidebar
  await expect(nav.getByRole('link', { name: 'Settings' })).toHaveCount(0);

  // A stock's page belongs to Research
  await page.goto('/research/TCS.NS');
  await expect(nav.getByRole('link', { name: 'Find stocks' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Monthly plan' })).toHaveCount(0);

  // The assistant opens from the header, or the floating button that's on every page
  await page.getByRole('button', { name: 'Open Kosh, the research assistant' }).click();
  await expect(page.getByRole('dialog', { name: 'Kosh, research assistant' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ask Kosh', exact: true })).toHaveCount(0);  // hidden while it's open
  await page.getByRole('button', { name: 'Close assistant' }).click();
  await expect(page.getByRole('dialog', { name: 'Kosh, research assistant' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Ask Kosh', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Kosh, research assistant' })).toBeVisible();
  await page.getByRole('button', { name: 'Close assistant' }).click();

  // Collapsing keeps every section reachable, by icon, and the current section's pages too
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  await expect(nav.getByRole('link', { name: 'Markets' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Find stocks' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Find stocks' }).locator('svg')).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Monthly plan' })).toHaveCount(0);
});

test.describe('phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test('a tab bar for the sections and a row of links for the section\'s pages', async ({ page }) => {
    await signedIn(page);
    await page.goto('/plan');
    const tabs = page.getByRole('navigation', { name: 'Sections' });
    await expect(tabs.getByRole('link')).toHaveText(['Home', 'Markets', 'Research', 'Portfolio', 'Plan']);
    await expect(tabs.getByRole('link', { name: 'Plan' })).toHaveAttribute('aria-current', 'page');
    const pages = page.getByRole('navigation', { name: 'Plan pages' });
    await expect(pages.getByRole('link', { name: 'Monthly plan' })).toHaveAttribute('aria-current', 'page');
    await pages.getByRole('link', { name: 'Calculators' }).click();
    await expect(page).toHaveURL(/\/calculators$/);
    await tabs.getByRole('link', { name: 'Markets' }).click();
    await expect(page).toHaveURL(/\/markets$/);
    await expect(page.getByRole('navigation', { name: 'Markets pages' }).getByRole('link', { name: 'Events' })).toBeVisible();
    // The drawer shows every section's pages
    await page.getByRole('button', { name: 'Open navigation' }).click();
    const nav = page.getByRole('navigation', { name: 'Main' });
    await expect(nav.getByRole('link', { name: 'Tax harvesting' })).toBeVisible();
    await expect(nav.getByRole('link', { name: 'Insurance cover' })).toBeVisible();
  });
});
