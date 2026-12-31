import { test, expect, type Page } from '@playwright/test';

async function signedIn(page: Page, me: Record<string, unknown>) {
  await page.addInitScript(() => localStorage.setItem('quantara_user', JSON.stringify({ id: '1', email: 'analyst@example.com' })));
  await page.route('**/api/v1/**', route => route.fulfill({ json: {} }));
  await page.route('**/api/v1/watchlist/**', route => route.fulfill({ json: route.request().url().includes('alerts') ? { alerts: [], unread_count: 0 } : { items: [] } }));
  await page.route('**/api/v1/auth/refresh', route => route.fulfill({ json: { access_token: 'tok' } }));
  await page.route('**/api/v1/users/me', route => route.fulfill({ json: { id: 1, email: 'analyst@example.com', ...me } }));
}

test('a free plan shows Kosh as premium instead of a chat box', async ({ page }) => {
  await signedIn(page, { plan: 'free', features: [] });
  await page.goto('/markets');
  await page.getByRole('button', { name: 'Ask Kosh', exact: true }).click();
  const kosh = page.getByRole('dialog', { name: 'Kosh, research assistant' });
  await expect(kosh).toContainText('Premium feature');
  await expect(kosh.getByRole('textbox', { name: 'Message' })).toHaveCount(0);
});

test('the demo invites visitors to sign up for premium features, and phones drop the floating Kosh button', async ({ page }) => {
  await signedIn(page, { plan: 'free', features: [], is_demo: true });
  await page.addInitScript(() => localStorage.setItem('quantara_user', JSON.stringify({ id: '1', email: 'demo@example.com', is_demo: true })));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/markets');
  await expect(page.getByRole('status').filter({ hasText: 'Demo: sample investor, changes off.' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ask Kosh', exact: true })).toBeHidden();  // the header icon opens it on phones
  await page.getByRole('button', { name: 'Open Kosh, the research assistant' }).click();
  const kosh = page.getByRole('dialog', { name: 'Kosh, research assistant' });
  await expect(kosh).toContainText("Kosh isn't part of the demo.");
  await expect(kosh).not.toContainText('person who invited you');
  await kosh.getByRole('button', { name: 'Sign up to try it' }).click();
  await expect(page).toHaveURL(/\/request-access$/);
  await expect(page.getByLabel('Email')).toBeVisible();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('quantara_user'))).toBeNull();  // left the demo
});

test('anyone can request access from the sign-in page', async ({ page }) => {
  let sent: unknown = null;
  await page.route('**/api/v1/auth/request-access', route => {
    sent = route.request().postDataJSON();
    return route.fulfill({ status: 202, json: { detail: "Thanks. We'll email you an invite link once your request is approved." } });
  });
  await page.goto('/login');
  await page.getByRole('link', { name: 'Request access' }).click();
  await expect(page.getByRole('heading', { name: 'Request access' })).toBeVisible();
  await page.getByLabel('Email').fill('new@example.com');
  await page.getByLabel(/What you'd like to use it for/).fill('Tracking my funds');
  await page.getByRole('button', { name: 'Request access' }).click();
  await expect(page.getByText('Request sent')).toBeVisible();
  expect(sent).toEqual({ email: 'new@example.com', note: 'Tracking my funds' });
});

test('an admin approves a request and changes a plan', async ({ page }) => {
  await signedIn(page, { plan: 'premium', features: ['email_alerts', 'kosh', 'mcp'], is_admin: true });
  let requests = [{ id: 7, email: 'new@example.com', note: 'Tracking my funds', created_at: '2026-12-28T10:00:00' }];
  let plan = 'free';
  await page.route('**/api/v1/admin/requests', route => route.fulfill({ json: requests }));
  await page.route('**/api/v1/admin/requests/7/approve', route => {
    requests = [];
    return route.fulfill({ json: { link: 'https://example.com/register?invite=abc', emailed: false } });
  });
  await page.route('**/api/v1/admin/users', route => route.fulfill({ json: [
    { id: 2, email: 'friend@example.com', plan, is_active: true, created_at: '2026-12-01T10:00:00' }] }));
  await page.route('**/api/v1/admin/users/2/plan', route => {
    plan = route.request().postDataJSON().plan;
    return route.fulfill({ json: { id: 2, email: 'friend@example.com', plan, is_active: true, created_at: '2026-12-01T10:00:00' } });
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'Account menu' }).click();
  await page.getByRole('menuitem', { name: 'Admin' }).click();
  await expect(page).toHaveURL(/\/admin$/);
  await page.getByRole('button', { name: 'Approve new@example.com' }).click();
  await expect(page.getByText('Send this link to new@example.com')).toBeVisible();
  await expect(page.getByLabel('Invite link')).toHaveValue('https://example.com/register?invite=abc');
  await expect(page.getByText('No requests waiting.')).toBeVisible();

  const plans = page.getByRole('group', { name: 'Plan for friend@example.com' });
  await plans.getByRole('button', { name: 'Premium' }).click();
  await expect(plans.getByRole('button', { name: 'Premium' })).toHaveAttribute('aria-pressed', 'true');
  expect(plan).toBe('premium');
});

test('the admin page turns away everyone else', async ({ page }) => {
  await signedIn(page, { plan: 'free', features: [], is_admin: false });
  await page.goto('/admin');
  await expect(page.getByText('Admins only')).toBeVisible();
  await page.getByRole('button', { name: 'Account menu' }).click();
  await expect(page.getByRole('menuitem', { name: 'Admin' })).toHaveCount(0);
});

test('an admin adds someone who never asked', async ({ page }) => {
  await signedIn(page, { plan: 'premium', features: [], is_admin: true });
  let sent: unknown = null;
  await page.route('**/api/v1/admin/requests', route => route.fulfill({ json: [] }));
  await page.route('**/api/v1/admin/users', route => route.fulfill({ json: [] }));
  await page.route('**/api/v1/admin/access', route => {
    sent = route.request().postDataJSON();
    return route.fulfill({ json: { link: 'https://example.com/register?invite=xyz', emailed: false } });
  });
  await page.goto('/admin');
  await page.getByLabel('Add someone').fill('friend@example.com');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByText('Send this link to friend@example.com')).toBeVisible();
  await expect(page.getByLabel('Invite link')).toHaveValue('https://example.com/register?invite=xyz');
  await expect(page.getByLabel('Add someone')).toHaveValue('');
  expect(sent).toEqual({ email: 'friend@example.com' });
});
