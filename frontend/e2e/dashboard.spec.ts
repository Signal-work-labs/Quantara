import { test, expect } from '@playwright/test';

test.describe('Dashboard E2E Tests', () => {
  test.beforeEach(async ({ page }) => {
    // A remembered profile plus a (mocked) refresh cookie restores the session
    await page.addInitScript(() => {
      window.localStorage.setItem(
        'quantara_user',
        JSON.stringify({ id: '1', email: 'analyst@quantara.com' })
      );
    });

    // Session restore: the httpOnly refresh cookie is exchanged for an access token
    await page.route('**/api/v1/auth/refresh', route =>
      route.fulfill({ json: { access_token: 'mocked_jwt_token_xyz', token_type: 'bearer' } })
    );

    // Mock API requests for dashboard data
    await page.route('**/api/v1/market/status', async route => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          vix: { value: 13.84, change_percent: -2.1 },
          alerts: [{ title: 'System Running Normally', severity: 'low' }],
        }),
      });
    });

    await page.route('**/api/v1/recommendations', async route => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          recommendations: [
            {
              ticker: 'AAPL',
              rank: 1,
              scores: {
                research_score: 95,
                signal_score: 85,
                risk_alignment_score: 90,
                macro_fit_score: 80,
                final_score: 88,
              },
              explanation: 'Top stock pick.',
              reasoning_metadata: { risk_score: 31.5 },
              verdict: 'Buy',
              you: { action: 'Keep, add elsewhere', note: 'Technology is 41% of your portfolio, above your 35% sector limit.', held: true },
            },
          ],
          total_count: 1,
          user_risk_level: 'MODERATE',
        }),
      });
    });

    await page.route('**/api/v1/signals', async route => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          signals: [
            {
              id: 1,
              ticker: 'AAPL',
              signal_type: 'BULLISH_TREND',
              strength: 80,
              confidence: 90,
              timestamp: '2026-06-26T12:00:00Z',
              metadata: {},
            },
          ],
          total_count: 1,
        }),
      });
    });
  });

  test('dashboard shows the market, ideas with plain columns, and signals in words', async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await expect(page.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible();

    const ideas = page.getByRole('region', { name: /Ideas for a moderate investor/ });
    const aaplRow = ideas.getByRole('row', { name: /AAPL/ });
    await expect(aaplRow).toContainText('88.0'); // match score
    await expect(aaplRow).toContainText('Low · 31.5'); // risk, in words and number
    await expect(aaplRow).toContainText('Strong'); // signal score above 70
    await expect(aaplRow).toContainText('You own it · Keep, add elsewhere'); // what it means given what you hold

    const signals = page.getByRole('region', { name: 'Recent signals' });
    await expect(signals).toContainText('AAPL · Bullish trend');
    await expect(signals).toContainText('Neutral'); // direction in words, not only colour (no direction in its data)
  });

  test('should navigate to Settings page and check theme toggles', async ({ page }) => {
    await page.goto('/');
    
    // Settings lives in the account menu
    await page.getByRole('button', { name: 'Account menu' }).click();
    await page.getByRole('menuitem', { name: 'Settings' }).click();

    // Verify we navigated to Settings
    await expect(page).toHaveURL(/\/settings/);
    await expect(page.locator('h1')).toContainText('Settings');

    // Theme buttons say which is on, and switching changes the page
    const themes = page.getByRole('group', { name: 'Theme' });
    const lightThemeBtn = themes.getByRole('button', { name: 'Light' });
    await expect(themes.getByRole('button', { name: 'Dark' })).toBeVisible();
    await lightThemeBtn.click();
    await expect(lightThemeBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('html')).toHaveClass(/light/);
  });
});

test('dashboard shows each portfolio with its holdings and their news', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('quantara_user', JSON.stringify({ id: '1', email: 'analyst@quantara.com' }));
  });
  await page.route('**/api/v1/**', route => route.fulfill({ json: {} }));
  await page.route('**/api/v1/watchlist/**', route =>
    route.fulfill({ json: route.request().url().includes('alerts') ? { alerts: [], unread_count: 0 } : { items: [] } })
  );
  await page.route('**/api/v1/auth/refresh', route => route.fulfill({ json: { access_token: 'tok' } }));
  const holding = (over: object) => ({ kind: 'stock', sector: null, currency: 'INR', avg_cost: 0, price: 0, cost_value: 0,
    unrealized_pnl: null, unrealized_pnl_pct: null, day_change: null, weight_by_value: null, shares: 1, ...over });
  await page.route('**/api/v1/portfolio/updates', route => route.fulfill({ json: { portfolios: [{
    portfolio_id: 7, name: 'Core',
    performance: {
      portfolio_id: 7, prices_as_of: null, weight_only_tickers: [],
      totals: [{ currency: 'INR', market_value: 9100, cost_value: 8000, unrealized_pnl: 1100, unrealized_pnl_pct: 13.75, day_change: 90, sector_allocation: {} }],
      holdings: [
        holding({ ticker: 'TCS.NS', name: 'TCS', market_value: 4000, day_change: -40, unrealized_pnl_pct: 5 }),
        holding({ ticker: 'ITC.NS', name: 'ITC', market_value: 4100, day_change: 100, unrealized_pnl_pct: 36.67 }),
        holding({ kind: 'fund', ticker: '200001', name: 'Example Flexi Cap Fund - Direct Plan - Growth', market_value: 1000, day_change: 30 }),
      ],
    },
    updates: { 'ITC.NS': [
      { kind: 'verdict', day: '2026-11-20', text: 'Verdict changed: Hold → Buy', tone: 'good', upcoming: false },
      { kind: 'event', day: '2026-11-25', text: 'Board meeting on results', tone: 'neutral', upcoming: true },
    ] },
  }] } }));

  const inTenDays = new Date(Date.now() + 10 * 864e5).toISOString().slice(0, 10);
  await page.route('**/api/v1/assets/', route => route.fulfill({ json: { total: 900, by_class: { debt: 900 }, assets: [
    { id: 1, kind: 'fd', name: 'Example FD', amount: 850, as_of: '2025-12-01', rate_pct: 7, matures_on: inTenDays, asset_class: 'debt', value: 900, tracks_gold: false },
    { id: 2, kind: 'fd', name: 'Far FD', amount: 1, as_of: '2025-12-01', rate_pct: 7, matures_on: '2030-01-01', asset_class: 'debt', value: 1, tracks_gold: false }] } }));
  await page.goto('/');
  const money = page.getByRole('region', { name: 'Your money' });  // the headline: every portfolio together
  await expect(money).toContainText('Net worth₹10,000');  // plus savings entered by hand
  const maturing = money.getByRole('list', { name: 'Maturing soon' });
  await expect(maturing).toContainText('Example FD matures');
  await expect(maturing).not.toContainText('Far FD');  // more than 90 days away
  await expect(money).toContainText('Value now₹9,100');
  await expect(money).toContainText('+₹90.00+1.00%today');
  await expect(money).toContainText('Gain or loss so far+₹1,100+13.75%');
  await expect(money).toContainText('Invested₹8,000');
  await expect(money.getByRole('list', { name: 'Split across portfolios' })).toHaveCount(0);  // one portfolio: no split
  const core = page.getByRole('article', { name: 'Core' });
  await expect(core).toContainText('₹9,100');
  await expect(core).toContainText('Today +₹90.00');
  await expect(core).toContainText('1 with news');
  // The holding with news comes first, then the biggest movers
  const rows = core.getByRole('listitem').filter({ has: page.getByRole('link') });
  await expect(rows.first()).toContainText('ITC');
  await expect(rows.first()).not.toContainText('.NS');  // tickers show without the exchange suffix
  await expect(rows.first()).toContainText('Verdict changed: Hold → Buy');
  await expect(rows.first()).toContainText('25 Nov');
  await expect(core).toContainText('Example Flexi Cap Fund');
  await expect(core).not.toContainText('Direct Plan');  // plan and option trimmed off fund names
  await expect(core.getByText('+2.50%').first()).toBeVisible();  // ITC: 100 on 4,000
});

test('home sums up this month: the plan to follow and the insurance gaps', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('quantara_user', JSON.stringify({ id: '1', email: 'analyst@quantara.com' })));
  await page.route('**/api/v1/**', route => route.fulfill({ json: {} }));
  await page.route('**/api/v1/watchlist/**', route => route.fulfill({ json: route.request().url().includes('alerts') ? { alerts: [], unread_count: 0 } : { items: [] } }));
  await page.route('**/api/v1/auth/refresh', route => route.fulfill({ json: { access_token: 'tok' } }));
  let saved = true;
  await page.route('**/api/v1/portfolio/action-plan**', route => route.fulfill({ json: saved
    ? { monthly: 20000, basis: 'x', review_count: 2, steps: [
        { action: 'buy', kind: 'fund', code: '1', name: 'Example Bond Fund', amount: 15000, where: [], why: '' },
        { action: 'buy', kind: 'fund', code: '2', name: 'Example Gold Fund', amount: 5000, where: [], why: '' },
        { action: 'sell', kind: 'stock', code: 'BIG.NS', name: 'Example Big', amount: 4850, where: [], why: '' }] }
    : { monthly: null, steps: [], review_count: 0 } }));
  await page.route('**/api/v1/protection', route => route.fulfill({ json: saved
    ? { profile: {}, saved_on: '2026-12-03', suggested: {}, strategy: { score: 42, life: { gap: 100 }, health: { gap: 0 }, parents_health: null, critical_illness: { gap: 5 }, personal_accident: { gap: 0 } } }
    : { profile: null, strategy: null, saved_on: null, suggested: {} } }));

  await page.goto('/');
  const month = page.getByRole('region', { name: /This month/ });
  await expect(month.getByRole('link', { name: /Monthly plan/ })).toContainText('Buy ₹20,000 across 2 holdings, trim 1, look again at 2.');
  await expect(month.getByRole('link', { name: /Insurance cover/ })).toContainText('42/1002 gaps to close');
  await expect(month.getByRole('link', { name: /Monthly plan/ })).toHaveAttribute('href', '/plan');

  saved = false;
  await page.reload();
  await expect(month).toContainText('Save what you invest each month to get a checklist.');
  await expect(month).toContainText('Check how much life and health cover your family needs.');
});

test('a running delay in market hours is said out loud', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('quantara_user', JSON.stringify({ id: '1', email: 'analyst@quantara.com' })));
  await page.route('**/api/v1/**', route => route.fulfill({ json: {} }));
  await page.route('**/api/v1/watchlist/**', route => route.fulfill({ json: route.request().url().includes('alerts') ? { alerts: [], unread_count: 0 } : { items: [] } }));
  await page.route('**/api/v1/auth/refresh', route => route.fulfill({ json: { access_token: 'tok' } }));
  await page.route('**/api/v1/market/data-health', route => route.fulfill({ json: {
    prices_updated_at: new Date().toISOString(), prices_stale: false, directory_updated_at: new Date().toISOString(), directory_stale: false,
    nse_open: true, quote_lag_seconds: 900 } }));
  await page.goto('/');
  await expect(page.getByRole('alert').filter({ hasText: 'about 15 minutes behind the market' })).toBeVisible();
});

test('stale prices while the price source refuses say so, not "restart the backend"', async ({ page }) => {
  await homeApi(page);
  await page.route('**/api/v1/market/data-health', route => route.fulfill({ json: {
    prices_updated_at: new Date(Date.now() - 3 * 3600_000).toISOString(), prices_stale: true,
    directory_updated_at: new Date().toISOString(), directory_stale: false, nse_open: false, source_refusing: true } }));
  await page.goto('/');
  await expect(page.getByRole('alert').filter({ hasText: "live price source isn't answering" })).toBeVisible();
  await expect(page.getByText('restart the backend')).toHaveCount(0);

  await page.goto('/no-such-page');
  await expect(page.getByText("There's no page here")).toBeVisible();
  await page.goto('/chats');
  await expect(page).toHaveURL(/\/gallery$/);
});

async function homeApi(page: import('@playwright/test').Page, opts: { lastVisit?: string } = {}) {
  await page.addInitScript(last => {
    localStorage.setItem('quantara_user', JSON.stringify({ id: '1', email: 'analyst@quantara.com' }));
    if (last) localStorage.setItem('quantara-last-visit', last);
  }, opts.lastVisit ?? '');
  await page.route('**/api/v1/**', route => route.fulfill({ json: {} }));
  await page.route('**/api/v1/watchlist/**', route => route.fulfill({ json: route.request().url().includes('alerts') ? { alerts: [], unread_count: 0 } : { items: [] } }));
  await page.route('**/api/v1/auth/refresh', route => route.fulfill({ json: { access_token: 'tok' } }));
}

test('a new user sees what to set up, and can hide it for good', async ({ page }) => {
  await homeApi(page);
  await page.route('**/api/v1/portfolio/', route => route.fulfill({ json: { portfolios: [], total_count: 0 } }));
  await page.route('**/api/v1/users/me', route => route.fulfill({ json: { id: 1, email: 'analyst@quantara.com', risk_level: 'Moderate' } }));
  await page.route('**/api/v1/portfolio/action-plan**', route => route.fulfill({ json: { monthly: null, basis: null, steps: [], review_count: 0 } }));
  await page.route('**/api/v1/protection', route => route.fulfill({ json: { profile: null, strategy: null, saved_on: null, suggested: {} } }));
  await page.goto('/');
  const setup = page.getByRole('region', { name: 'Get started' });
  await expect(setup).toContainText('1 of 4 done');  // the risk level is already set
  await expect(setup.getByRole('link', { name: /Add your holdings/ })).toHaveAttribute('href', '/portfolios');
  await setup.getByRole('button', { name: 'Hide' }).click();
  await expect(setup).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Get started' })).toHaveCount(0);  // stays hidden
});

test('home says what changed since the last visit, verdict changes first', async ({ page }) => {
  const day = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10);
  await homeApi(page, { lastVisit: new Date(Date.now() - 3 * 86400000).toISOString() });
  await page.route('**/api/v1/portfolio/updates', route => route.fulfill({ json: { portfolios: [{
    portfolio_id: 7, name: 'Core',
    performance: { portfolio_id: 7, prices_as_of: null, weight_only_tickers: [], totals: [], holdings: [
      { kind: 'stock', ticker: 'ITC.NS', name: 'ITC', sector: null, currency: 'INR', shares: 1, avg_cost: 0, price: 0, cost_value: 0, market_value: 0,
        unrealized_pnl: null, unrealized_pnl_pct: null, day_change: null, weight_by_value: null }] },
    updates: { 'ITC.NS': [
      { kind: 'results', day: day(-1), text: 'Q2 results filed', tone: 'neutral', upcoming: false },
      { kind: 'verdict', day: day(0), text: 'Verdict changed: Hold → Buy', tone: 'good', upcoming: false },
      { kind: 'event', day: day(-10), text: 'Old news before the last visit', tone: 'neutral', upcoming: false },
      { kind: 'event', day: day(5), text: 'Board meeting ahead', tone: 'neutral', upcoming: true },
    ] },
  }] } }));
  await page.route('**/api/v1/watchlist/alerts', route => route.fulfill({ json: { unread_count: 1, alerts: [
    { id: 1, kind: 'price', message: 'ITC is above 300', ticker: 'ITC.NS', signal_type: 'price', strength: 0, detected_at: new Date().toISOString(), unread: true }] } }));
  await page.route('**/api/v1/portfolio/action-plan**', route => route.fulfill({ json: { monthly: 10000, basis: 'x', review_count: 0, steps: [
    { action: 'buy', kind: 'fund', code: '1', name: 'Example Fund', amount: 5000, where: [], why: '' },
    { action: 'buy', kind: 'fund', code: '2', name: 'Other Fund', amount: 5000, where: [], why: '' }] } }));
  await page.goto('/');
  const since = page.getByRole('region', { name: 'Since you last looked' });
  await expect(since).toContainText('Your last visit was 3d ago');
  const lines = since.getByRole('listitem');
  await expect(lines.first()).toContainText('Verdict changed: Hold → Buy');
  await expect(since).toContainText('Q2 results filed');
  await expect(since).not.toContainText('Old news before the last visit');
  await expect(since).not.toContainText('Board meeting ahead');  // upcoming, not news
  await expect(since).toContainText('1 alert fired: ITC is above 300');
  await expect(since.getByRole('link', { name: '2 steps left in this month\'s plan' })).toHaveAttribute('href', '/plan');
});

test('a first visit shows no "since you last looked"', async ({ page }) => {
  await homeApi(page);
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Since you last looked' })).toHaveCount(0);
});

test('the track record counts stocks, not daily calls, and says when it is too early to judge', async ({ page }) => {
  await homeApi(page);
  const asked: URLSearchParams[] = [];
  await page.route('**/api/v1/recommendations/track-record**', route => { asked.push(new URL(route.request().url()).searchParams); return route.fulfill({ json: {
    risk_level: 'Moderate', horizon_days: 30, tracking_since: '2026-11-09', first_results_on: '2026-12-09', all_rated_avg_return_pct: -0.8,
    verdicts: [{ verdict: 'Buy', count: 9, stocks: 3, avg_return_pct: -8.7, vs_all_rated_pct: -7.9, share_that_rose_pct: 33.3 }],
  } }); });
  await page.goto('/');
  const card = page.getByRole('region', { name: 'How past verdicts did' });
  await expect(card.getByRole('cell', { name: '3', exact: true })).toHaveAttribute('title', '9 daily calls');
  await expect(card).toContainText('Too early to judge');

  // The numbers-only verdicts, for today's Nifty 50 members
  await card.getByRole('group', { name: 'Which verdicts' }).getByRole('button', { name: 'Numbers, Nifty 50' }).click();
  await expect(card).toContainText('Nifty 50 stocks, numbers-only verdicts');
  await expect.poll(() => { const p = asked.at(-1); return p && `${p.get('basis')} ${p.get('universe')}`; }).toBe('data nifty50');
});

test('on a holiday the header says NSE is closed and moves are labelled by their session', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('quantara_user', JSON.stringify({ id: '1', email: 'analyst@quantara.com' })));
  await page.route('**/api/v1/**', route => route.fulfill({ json: {} }));
  await page.route('**/api/v1/watchlist/**', route => route.fulfill({ json: route.request().url().includes('alerts') ? { alerts: [], unread_count: 0 }
    : { items: [{ ticker: 'EXAMPLE.NS', name: 'Example Limited', price: '₹100.00', change_pct: 1.2, risk: 40, price_stale: false }] } }));
  await page.route('**/api/v1/auth/refresh', route => route.fulfill({ json: { access_token: 'tok' } }));
  await page.route('**/api/v1/market/data-health', route => route.fulfill({ json: {
    prices_updated_at: '2026-12-24T10:00:00Z', prices_stale: false, directory_updated_at: new Date().toISOString(), directory_stale: false,
    nse_open: false, market_state: 'holiday', last_session: '2026-12-24' } }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/');
  await expect(page.getByRole('status').filter({ hasText: 'NSE closed · holiday' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'What you follow' })).toBeVisible();
  const watchlist = page.getByRole('region', { name: 'Watchlist', exact: true });
  await expect(watchlist.getByRole('columnheader', { name: 'Change, 24 Dec' })).toBeVisible();
  await expect(watchlist.getByText('NSE · Last close')).toBeVisible();
});

test('a section that fails to load offers to try again', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('quantara_user', JSON.stringify({ id: '1', email: 'analyst@quantara.com' })));
  await page.route('**/api/v1/**', route => route.fulfill({ json: {} }));
  await page.route('**/api/v1/auth/refresh', route => route.fulfill({ json: { access_token: 'tok' } }));
  let down = true;
  await page.route('**/api/v1/watchlist/**', route => {
    if (route.request().url().includes('alerts')) return route.fulfill({ json: { alerts: [], unread_count: 0 } });
    return down ? route.fulfill({ status: 500, json: { detail: 'down' } })
      : route.fulfill({ json: { items: [{ ticker: 'EXAMPLE.NS', name: 'Example Limited', price: 100, change_pct: 1.2 }] } });
  });

  await page.goto('/');
  const watchlist = page.getByRole('region', { name: 'Watchlist', exact: true });
  await expect(watchlist.getByRole('alert')).toHaveText("Couldn't load your watchlist.");
  down = false;
  await watchlist.getByRole('button', { name: 'Try again' }).click();
  await expect(watchlist).toContainText('Example Limited');
});
