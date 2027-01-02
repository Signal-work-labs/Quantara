import { test, expect } from '@playwright/test';

test.describe('Authentication Flow', () => {
  test('should redirect unauthenticated users to login page', async ({ page }) => {
    // Mock API requests to return 401 Unauthorized so redirect is triggered
    await page.route('**/api/v1/**', async route => {
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ detail: 'Not authenticated' }),
      });
    });

    // Navigate to dashboard root
    await page.goto('/');
    
    // Expect redirection to login
    await expect(page).toHaveURL(/\/login/);
    
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  });

  test('should display login fields and allow typing credentials', async ({ page }) => {
    await page.goto('/login');
    
    const emailInput = page.locator('#email');
    const passwordInput = page.locator('#password');
    const submitBtn = page.locator('button[type="submit"]');
    
    await expect(emailInput).toBeVisible();
    await expect(passwordInput).toBeVisible();
    await expect(submitBtn).toBeVisible();
    
    // Fill credentials
    await emailInput.fill('analyst@quantara.com');
    await passwordInput.fill('secure_token_1234');
    
    // Verify values typed
    await expect(emailInput).toHaveValue('analyst@quantara.com');
    await expect(passwordInput).toHaveValue('secure_token_1234');
  });

  test('should show error with invalid credentials', async ({ page }) => {
    await page.goto('/login');
    
    // Mock the backend auth endpoint to return 401 Unauthorized
    await page.route('**/api/v1/auth/login', async route => {
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ detail: 'Invalid credentials provided' }),
      });
    });

    await page.locator('#email').fill('wrong@quantara.com');
    await page.locator('#password').fill('wrongpassword');
    await page.locator('button[type="submit"]').click();
    
    // Verify error message container appears
    const errorContainer = page.locator('text=Invalid credentials provided');
    await expect(errorContainer).toBeVisible();
  });

  test('should redirect unauthenticated users attempting to access /risk and /simulation', async ({ page }) => {
    // Navigate directly to private routes without token in storage
    await page.goto('/risk');
    await expect(page).toHaveURL(/\/login/);

    await page.goto('/simulation');
    await expect(page).toHaveURL(/\/login/);
  });

  test('should allow user to open profile dropdown and log out', async ({ page }) => {
    // A remembered profile; the session itself comes from the mocked refresh cookie
    await page.addInitScript(() => {
      localStorage.setItem(
        'quantara_user',
        JSON.stringify({
          id: '1',
          email: 'analyst@quantara.com',
          risk_level: 'Moderate',
          volatility_tolerance: 60.0,
        })
      );
    });

    // Mock API requests (later routes take precedence)
    await page.route('**/api/v1/**', async route => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({}),
      });
    });
    await page.route('**/api/v1/auth/refresh', route =>
      route.fulfill({ json: { access_token: 'mock_jwt_token_123', token_type: 'bearer' } })
    );
    const logoutCall = page.waitForRequest(req => req.url().endsWith('/auth/logout') && req.method() === 'POST');

    await page.goto('/');
    await expect(page).toHaveURL('/');

    // Open the account menu; it shows who is signed in
    await page.getByRole('button', { name: 'Account menu' }).click();
    await expect(page.getByRole('menu')).toContainText('analyst@quantara.com');

    // Verify dropdown content
    await expect(page.getByRole('menuitem', { name: 'Account' })).toBeVisible();
    const logoutBtn = page.getByRole('menuitem', { name: 'Sign out' });
    await expect(logoutBtn).toBeVisible();

    // Click logout
    await logoutBtn.click();

    // Should revoke server-side, redirect to login and forget the profile
    await logoutCall;
    await expect(page).toHaveURL(/\/login/);
    const stored = await page.evaluate(() => localStorage.getItem('quantara_user'));
    expect(stored).toBeNull();
  });
});


test('an expired session (refresh rejected) returns to login', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('quantara_user', JSON.stringify({ id: '1', email: 'analyst@quantara.com' }));
  });
  await page.route('**/api/v1/auth/refresh', route =>
    route.fulfill({ status: 401, json: { detail: 'Invalid or expired refresh token' } })
  );

  await page.goto('/portfolios');
  await expect(page).toHaveURL(/\/login/);
  expect(await page.evaluate(() => localStorage.getItem('quantara_user'))).toBeNull();
});

test('someone already signed in is sent past the sign-in and sign-up pages', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('quantara_user', JSON.stringify({ id: '1', email: 'analyst@quantara.com' })));
  await page.route('**/api/v1/**', route => route.fulfill({ json: {} }));
  await page.route('**/api/v1/watchlist/**', route =>
    route.fulfill({ json: route.request().url().includes('alerts') ? { alerts: [], unread_count: 0 } : { items: [] } }));
  await page.route('**/api/v1/auth/refresh', route => route.fulfill({ json: { access_token: 'tok' } }));

  await page.goto('/login');
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { name: 'Home' })).toBeVisible();
  await page.goto('/register');
  await expect(page).toHaveURL(/\/$/);
  await page.goto('/reset-password?token=example');  // a reset link still opens while signed in
  await expect(page).toHaveURL(/\/reset-password/);
});

test('signing in returns you to the page you asked for', async ({ page }) => {
  await page.route('**/api/v1/**', route => route.fulfill({ status: 401, json: { detail: 'Not authenticated' } }));
  await page.goto('/calculators');
  await expect(page).toHaveURL(/\/login/);

  await page.route('**/api/v1/**', route => route.fulfill({ json: {} }));
  await page.route('**/api/v1/watchlist/**', route =>
    route.fulfill({ json: route.request().url().includes('alerts') ? { alerts: [], unread_count: 0 } : { items: [] } }));
  await page.route('**/api/v1/auth/login', route => route.fulfill({ json: { access_token: 'tok', token_type: 'bearer' } }));
  await page.route('**/api/v1/users/me', route => route.fulfill({ json: { id: 1, email: 'analyst@quantara.com' } }));
  await page.locator('#email').fill('analyst@quantara.com');
  await page.locator('#password').fill('example-password');
  await page.locator('button[type="submit"]').click();
  await expect(page).toHaveURL(/\/calculators$/);
});

test('sign-up sends the code from the invite link, and asks for one without it', async ({ page }) => {
  let sent: Record<string, unknown> | null = null;
  await page.route('**/api/v1/auth/refresh', route => route.fulfill({ status: 401, json: { detail: 'no session' } }));
  await page.route('**/api/v1/auth/register', async route => {
    sent = route.request().postDataJSON();
    await route.fulfill({ status: 201, json: { access_token: 'tok', token_type: 'bearer' } });
  });
  await page.route('**/api/v1/users/me', route => route.fulfill({ json: { id: 5, email: 'friend@example.com' } }));
  await page.route('**/api/v1/**', route => route.fallback());

  await page.goto('/register');
  await expect(page.getByText('Sign-up is by invitation')).toBeVisible();

  await page.goto('/register?invite=example-code');
  await expect(page.getByText('Sign-up is by invitation')).toHaveCount(0);
  await page.getByLabel('Email').fill('friend@example.com');
  await page.getByLabel('Password', { exact: true }).fill('Example-pass-123');
  await page.getByLabel('Confirm password').fill('Example-pass-123');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect.poll(() => sent).toMatchObject({ email: 'friend@example.com', invite: 'example-code' });
});

test('Google sign-in: button only when the server has it, and finishing it signs in', async ({ page }) => {
  await page.route('**/api/v1/auth/google/enabled', route => route.fulfill({ json: { enabled: false } }));
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toHaveCount(0);

  await page.route('**/api/v1/auth/google/enabled', route => route.fulfill({ json: { enabled: true } }));
  await page.goto('/login?google=not_allowed');
  await expect(page.getByText("This Google account doesn't have access to Quantara.")).toBeVisible();
  // A refused Google address is pointed at the way in
  await expect(page.getByRole('alert').getByRole('link', { name: 'Request access' })).toHaveAttribute('href', '/request-access');
  await expect(page.getByRole('button', { name: 'Continue with Google' })).toBeVisible();
  await expect(page).toHaveURL(/\/login$/);  // the result is cleared from the address bar

  await page.route('**/api/v1/auth/refresh', route => route.fulfill({ json: { access_token: 'tok' } }));
  await page.route('**/api/v1/users/me', route =>
    route.fulfill({ json: { id: 1, email: 'friend@example.com', risk_level: 'moderate' } }));
  await page.route('**/api/v1/**', route => route.fallback());
  await page.goto('/login?google=done');
  await expect(page).not.toHaveURL(/\/login/);
});

test('Google sign-in on a two-factor account asks for the code, then signs in', async ({ page }) => {
  await page.route('**/api/v1/auth/google/enabled', route => route.fulfill({ json: { enabled: true } }));
  let sent: unknown = null;
  await page.route('**/api/v1/auth/google/verify', route => {
    sent = route.request().postDataJSON();
    return (sent as { code: string }).code === '000000'
      ? route.fulfill({ status: 401, json: { detail: 'Invalid two-factor code' } })
      : route.fulfill({ json: { access_token: 'tok' } });
  });
  await page.route('**/api/v1/users/me', route =>
    route.fulfill({ json: { id: 1, email: 'friend@example.com', risk_level: 'moderate' } }));
  await page.goto('/login?google=code');
  await expect(page.getByRole('heading', { name: 'One more step' })).toBeVisible();
  await expect(page.getByLabel('Password')).toHaveCount(0);
  await page.getByLabel('Two-factor code').fill('000000');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Invalid two-factor code')).toBeVisible();
  await page.getByLabel('Two-factor code').fill('123456');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect.poll(() => sent).toEqual({ code: '123456' });
  await expect(page).not.toHaveURL(/\/login/);
});

test.describe('Demo account', () => {
  const demoApi = async (page: import('@playwright/test').Page, opened: string[]) => {
    await page.route('**/api/v1/**', route => route.fulfill({ json: {} }));
    await page.route('**/api/v1/alerts/reminders/**', route => route.fulfill({ json: [] }));
    await page.route('**/api/v1/auth/refresh', route => route.fulfill({ status: 401, json: { detail: 'no session' } }));
    await page.route('**/api/v1/auth/demo', route => { opened.push('demo'); return route.fulfill({ json: { access_token: 'demo-token', token_type: 'bearer' } }); });
    await page.route('**/api/v1/users/me', route => route.fulfill({ json: { id: 9, email: 'demo@example.com', risk_level: 'Moderate', is_demo: true } }));
  };

  test('opens from the sign-in page without a password and says changes are off', async ({ page }) => {
    const opened: string[] = [];
    await demoApi(page, opened);
    await page.goto('/login');
    await page.getByRole('button', { name: 'Try the demo, no account needed' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'You’re looking at the demo' })).toContainText('Changes are turned off');
    expect(opened).toEqual(['demo']);
    await expect(page.getByRole('button', { name: 'Sign in to use your own' })).toBeVisible();
  });

  test('the /welcome/ link (/login?demo) opens it straight away', async ({ page }) => {
    const opened: string[] = [];
    await demoApi(page, opened);
    await page.goto('/login?demo');
    await expect(page.getByText('You’re looking at the demo')).toBeVisible();
    expect(opened).toEqual(['demo']);
  });
});
