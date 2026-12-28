import { test, expect } from '@playwright/test';

async function mockAuthenticatedSession(page: import('@playwright/test').Page) {
  await page.addInitScript(() => {
    localStorage.setItem(
      'quantara_user',
      JSON.stringify({ id: '1', email: 'analyst@quantara.com', risk_level: 'Moderate', volatility_tolerance: 60.0 }),
    );
  });
  await page.route('**/api/v1/auth/refresh', route =>
    route.fulfill({ json: { access_token: 'mock_jwt_token_123', token_type: 'bearer' } }),
  );
  await page.route('**/api/v1/users/me', route =>
    route.fulfill({ json: { id: 1, email: 'analyst@quantara.com', risk_level: 'Moderate', volatility_tolerance: 60.0 } }),
  );
}

test('Register disables form inputs and submit button without an invite code', async ({ page }) => {
  await page.goto('/register');
  await expect(page.getByText('Sign-up is by invitation')).toBeVisible();
  await expect(page.getByLabel('Email')).toBeDisabled();
  await expect(page.getByLabel('Password', { exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Create account' })).toBeDisabled();
});

test('Login 2FA input allows alphanumeric recovery codes (no numeric inputMode)', async ({ page }) => {
  await page.route('**/api/v1/auth/google/enabled', route => route.fulfill({ json: { enabled: true } }));
  await page.goto('/login?google=code');
  const codeInput = page.getByLabel('Two-factor code');
  await expect(codeInput).toBeVisible();
  await expect(codeInput).not.toHaveAttribute('inputmode', 'numeric');
});

test('Markets themes query error shows error message and retry instead of infinite skeleton', async ({ page }) => {
  await page.route('**/api/v1/**', route => route.fulfill({ json: {} }));
  await mockAuthenticatedSession(page);
  await page.route('**/api/v1/market/overview', route =>
    route.fulfill({ json: { indices: [], gainers: [], losers: [], sectors: [] } }),
  );
  await page.route('**/api/v1/market/themes', route =>
    route.fulfill({ status: 500, json: { detail: 'Upstream error' } }),
  );

  await page.goto('/markets');
  await expect(page.getByText("Couldn't load themes.")).toBeVisible();
  await expect(page.getByRole('button', { name: 'Try again' })).toBeVisible();
});

test('ResearchExplorer surfaces non-422 search errors instead of empty state', async ({ page }) => {
  await page.route('**/api/v1/**', route => route.fulfill({ json: {} }));
  await mockAuthenticatedSession(page);
  await page.route('**/api/v1/stocks/search**', route =>
    route.fulfill({ status: 500, json: { detail: 'Database unavailable' } }),
  );

  await page.goto('/explorer');
  // stocksSearch retries 3 times with exponential backoff (~7s) before surfacing searchError
  await expect(page.getByText("Couldn't load stocks right now.")).toBeVisible({ timeout: 12000 });
  await expect(page.getByText('No stocks match')).toHaveCount(0);
});

test('StockDetail surfaces metadata fetch errors with retry', async ({ page }) => {
  await page.route('**/api/v1/**', route => route.fulfill({ json: {} }));
  await mockAuthenticatedSession(page);
  await page.route('**/api/v1/stocks/search**', route =>
    route.fulfill({ status: 500, json: { detail: 'Failed' } }),
  );

  await page.goto('/research/TCS.NS');
  await expect(page.getByText("Couldn't load stock details.")).toBeVisible();
});

test('Settings shows error and retry when credentials fetch fails', async ({ page }) => {
  await page.route('**/api/v1/**', route => route.fulfill({ json: {} }));
  await mockAuthenticatedSession(page);
  await page.route('**/api/v1/users/credentials', route =>
    route.fulfill({ status: 500, json: { detail: 'Server error' } }),
  );

  await page.goto('/settings');
  await expect(page.getByText("Couldn't load your saved keys.")).toBeVisible();
});

test('Portfolios holding editor rows do not overflow horizontally on mobile', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/api/v1/**', route => route.fulfill({ json: {} }));
  await mockAuthenticatedSession(page);
  await page.route('**/api/v1/portfolios', route => route.fulfill({ json: [] }));

  await page.goto('/portfolios');
  await page.getByRole('button', { name: 'New portfolio' }).click();
  await expect(page.getByLabel('Ticker')).toBeVisible();
  const overflows = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  expect(overflows).toBe(false);
});
