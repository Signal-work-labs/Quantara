import { test, expect, type Page } from '@playwright/test';

async function signedIn(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('quantara_user', JSON.stringify({ id: '1', email: 'analyst@quantara.com' }));
  });
  await page.route('**/api/v1/**', route => route.fulfill({ json: {} }));
  await page.route('**/api/v1/watchlist/**', route =>
    route.fulfill({ json: route.request().url().includes('alerts') ? { alerts: [], unread_count: 0 } : { items: [] } })
  );
  await page.route('**/api/v1/stocks/search**', route => route.fulfill({ json: { stocks: [], total_count: 0 } }));
  await page.route('**/api/v1/auth/refresh', route => route.fulfill({ json: { access_token: 'tok' } }));
}

test('holdings page shows value, P&L and separate currency totals', async ({ page }) => {
  await signedIn(page);
  const now = new Date().toISOString();
  await page.route('**/api/v1/portfolio/', route => route.fulfill({
    json: { portfolios: [{ id: 7, name: 'Core', description: null, initial_investment: 100000, positions: [], created_at: now, updated_at: now }], total_count: 1 },
  }));
  await page.route('**/api/v1/portfolio/7/performance', route => route.fulfill({
    json: {
      portfolio_id: 7,
      prices_as_of: now,
      weight_only_tickers: ['GLD'],
      holdings: [
        { ticker: 'AAPL', name: 'Apple', sector: 'Technology', currency: 'USD', shares: 10, avg_cost: 150, price: 200,
          market_value: 2000, cost_value: 1500, unrealized_pnl: 500, unrealized_pnl_pct: 33.33, day_change: 100, weight_by_value: 100 },
        { ticker: 'TCS.NS', name: 'TCS', sector: 'IT', currency: 'INR', shares: 2, avg_cost: 3500, price: 4000,
          market_value: 8000, cost_value: 7000, unrealized_pnl: 1000, unrealized_pnl_pct: 14.29, day_change: -200, weight_by_value: 100 },
        { kind: 'fund', ticker: '200001', name: 'Example Flexi Cap Fund - Direct Plan - Growth', sector: 'Equity Scheme - Flexi Cap Fund',
          currency: 'INR', shares: 20, avg_cost: 40, price: 50, market_value: 1000, cost_value: 800, unrealized_pnl: 200,
          unrealized_pnl_pct: 25, day_change: 10, weight_by_value: 11.1, price_date: '2020-01-03' },
      ],
      totals: [
        { currency: 'INR', market_value: 8000, cost_value: 7000, unrealized_pnl: 1000, unrealized_pnl_pct: 14.29, day_change: -200, sector_allocation: { IT: 100 } },
        { currency: 'USD', market_value: 2000, cost_value: 1500, unrealized_pnl: 500, unrealized_pnl_pct: 33.33, day_change: 100, sector_allocation: { Technology: 100 } },
      ],
    },
  }));

  await page.goto('/portfolios/7');

  await expect(page.getByRole('heading', { name: 'Core' })).toBeVisible();
  await expect(page.getByText('USD holdings')).toBeVisible();
  await expect(page.getByText('INR holdings')).toBeVisible();
  const aapl = page.getByRole('row', { name: /AAPL/ });
  await expect(aapl).toContainText('$2,000.00');
  await expect(aapl).toContainText('+$500.00');
  await expect(page.getByRole('row', { name: /TCS · IT/ })).toContainText('-₹200.00');  // ticker without .NS under the name
  await expect(aapl.getByRole('link', { name: 'Apple' })).toHaveAttribute('href', '/research/AAPL');  // company name first
  await expect(page.getByText("GLD has no share count, so it isn't valued. Edit the portfolio to add one.")).toBeVisible();
  // A fund: named, not linked to a stock page, valued at NAV
  const fund = page.getByRole('row', { name: /Example Flexi Cap Fund/ });
  await expect(fund).toContainText('Mutual fund · Equity Scheme - Flexi Cap Fund');
  await expect(fund).toContainText('₹1,000');
  await expect(fund.getByRole('link')).toHaveCount(0);
  await expect(fund).toContainText('NAV of 3 Jan');  // an old NAV says so, instead of passing for today's move

  // Worst performer first; clicking the header flips the order
  const firstHolding = () => page.getByRole('rowheader').first();
  await expect(firstHolding()).toContainText('TCS · IT');  // +14.29%, below the fund (+25%) and AAPL (+33.33%)
  await page.getByRole('button', { name: 'Gain or loss' }).click();
  await expect(firstHolding()).toContainText('AAPL');
  await expect(page.getByRole('columnheader', { name: 'Gain or loss' })).toHaveAttribute('aria-sort', 'descending');
});

test('portfolios page totals every portfolio and shows each one\'s value, today and gain or loss', async ({ page }) => {
  await signedIn(page);
  const now = new Date().toISOString();
  const portfolio = (id: number, name: string) => ({ id, name, description: null, initial_investment: 5000, positions: [], funds: [], created_at: now, updated_at: now });
  await page.route('**/api/v1/portfolio/', route => route.fulfill({
    json: { portfolios: [portfolio(1, 'Stocks'), portfolio(2, 'Funds'), portfolio(3, 'Ideas')], total_count: 3 },
  }));
  const totals = (mv: number, cost: number, day: number) => [{ currency: 'INR', market_value: mv, cost_value: cost,
    unrealized_pnl: mv - cost, unrealized_pnl_pct: ((mv - cost) / cost) * 100, day_change: day, sector_allocation: {} }];
  const perf = (id: number, t: object[]) => ({ portfolio_id: id, prices_as_of: now, weight_only_tickers: [], holdings: [], totals: t });
  await page.route('**/api/v1/portfolio/updates', route => route.fulfill({ json: { portfolios: [
    { portfolio_id: 1, name: 'Stocks', updates: {}, performance: perf(1, totals(9000, 10000, -300)) },
    { portfolio_id: 2, name: 'Funds', updates: {}, performance: perf(2, totals(6000, 5000, 60)) },
    { portfolio_id: 3, name: 'Ideas', updates: {}, performance: perf(3, []) },  // weights only: not valued
  ] } }));

  await page.goto('/portfolios');
  const all = page.getByRole('region', { name: 'All 2 portfolios together' });
  await expect(all).toContainText('₹15,000');   // 9,000 + 6,000
  await expect(all).toContainText('-₹240.00');     // -300 + 60
  await expect(all).toContainText('0.00%');        // -1,000 + 1,000: even overall
  const stocks = page.getByRole('region', { name: 'Stocks' });
  await expect(stocks).toContainText('₹9,000');
  await expect(stocks).toContainText('-₹1,000');
  await expect(stocks).toContainText('-10.00%');
  await expect(stocks).not.toContainText('invested');
  await expect(page.getByRole('region', { name: 'Ideas' })).toContainText(/5,000\s*invested/);  // no share counts: what was put in
});

test('the portfolios page shows dividend income, what is coming and what pays nothing', async ({ page }) => {
  await signedIn(page);
  const now = new Date().toISOString();
  await page.route('**/api/v1/portfolio/', route => route.fulfill({ json: { portfolios: [
    { id: 1, name: 'Stocks', description: null, initial_investment: 0, positions: [], funds: [], created_at: now, updated_at: now }], total_count: 1 } }));
  await page.route('**/api/v1/portfolio/updates', route => route.fulfill({ json: { portfolios: [{ portfolio_id: 1, name: 'Stocks', updates: {},
    performance: { portfolio_id: 1, prices_as_of: now, weight_only_tickers: [], holdings: [], totals: [{ currency: 'INR', market_value: 3000,
      cost_value: 2200, unrealized_pnl: 800, unrealized_pnl_pct: 36, day_change: 0, sector_allocation: {} }] } }] } }));
  await page.route('**/api/v1/portfolio/dividends', route => route.fulfill({ json: {
    totals: [{ currency: 'INR', income: 60, yield_pct: 2, yield_on_cost: 2.73 }],
    payers: [{ ticker: 'AAA.NS', name: 'Example A', currency: 'INR', shares: 20, per_share: 3, income: 60, yield_pct: 3, payments: 2, last_ex_date: '2026-08-10' }],
    non_payers: ['Example B'],
    upcoming: [{ ticker: 'AAA.NS', name: 'Example A', ex_date: '2026-12-05', per_share: 2, amount: 40, subject: 'Interim Dividend - Rs 2 Per Share' }],
    funds: 3,
  } }));

  await page.goto('/portfolios');
  const panel = page.getByRole('region', { name: 'Dividend income' });
  await expect(panel).toContainText('₹60.00');
  await expect(panel).toContainText("2.00% of today's value · 2.73% of what you paid");
  await expect(panel).toContainText('Example A · goes ex 5 Dec · ₹2.00 a share₹40.00');
  await expect(panel.getByRole('row', { name: /Example A/ })).toContainText('2 payments, last ex 10 Aug');
  await expect(panel).toContainText('Paid nothing in the last 12 months: Example B.');
  await expect(panel).toContainText("Your 3 funds aren't counted");
});

test('the portfolios page lists what trails its peers, furthest behind first', async ({ page }) => {
  await signedIn(page);
  const now = new Date().toISOString();
  await page.route('**/api/v1/portfolio/', route => route.fulfill({ json: { portfolios: [
    { id: 1, name: 'Stocks', description: null, initial_investment: 0, positions: [], funds: [], created_at: now, updated_at: now }], total_count: 1 } }));
  await page.route('**/api/v1/portfolio/updates', route => route.fulfill({ json: { portfolios: [{ portfolio_id: 1, name: 'Stocks', updates: {},
    performance: { portfolio_id: 1, prices_as_of: now, weight_only_tickers: [], holdings: [], totals: [{ currency: 'INR', market_value: 3000,
      cost_value: 2200, unrealized_pnl: 800, unrealized_pnl_pct: 36, day_change: 0, sector_allocation: {} }] } }] } }));
  await page.route('**/api/v1/portfolio/laggards', route => route.fulfill({ json: {
    laggards: [
      { kind: 'stock', code: 'LAG.NS', name: 'Example Lagger', value: 800, gain: -200, gain_pct: -20, return_pct: -5, peer_median: 9, years: 1, peers: 'Banks stocks', behind: 14, held_in: ['Stocks'] },
      { kind: 'fund', code: '9', name: 'Example Flexi Fund - Direct Plan - Growth', value: 5000, gain: 400, gain_pct: 8.7, return_pct: 12, peer_median: 13.5, years: 3, peers: 'flexi cap funds', behind: 1.5, held_in: [] },
    ],
    keeping_up: 5, unchecked: ['Example Lone'],
  } }));

  await page.goto('/portfolios');
  const panel = page.getByRole('region', { name: 'Lagging their peers' });
  await expect(panel).toContainText('2 of 7 holdings checked trail their peers.');
  const lagger = panel.getByRole('row', { name: /Example Lagger/ });
  await expect(lagger).toContainText('1 year: -5.0% a year vs 9.0% for Banks stocks · in Stocks');
  await expect(lagger).toContainText('14.0 pts');
  await expect(lagger).toContainText('-₹200.00');
  await expect(panel.getByRole('row', { name: /Example Flexi Fund/ })).toContainText('3 years: 12.0% a year vs 13.5% for flexi cap funds');
  await expect(panel).toContainText('Not judged (too few peers or too short a history): Example Lone.');
  await expect(panel.getByRole('link', { name: 'Tax harvesting' })).toHaveAttribute('href', '/tax');
});

test('the portfolios page checks the balance of all portfolios together and says where to sell', async ({ page }) => {
  await signedIn(page);
  const now = new Date().toISOString();
  const portfolio = (id: number, name: string) => ({ id, name, description: null, initial_investment: 5000, positions: [], funds: [], created_at: now, updated_at: now });
  await page.route('**/api/v1/portfolio/', route => route.fulfill({ json: { portfolios: [portfolio(1, 'Broker A'), portfolio(2, 'Broker B')], total_count: 2 } }));
  const totals = [{ currency: 'INR', market_value: 1000, cost_value: 1000, unrealized_pnl: 0, unrealized_pnl_pct: 0, day_change: 0, sector_allocation: {} }];
  const perf = (id: number) => ({ portfolio_id: id, prices_as_of: now, weight_only_tickers: [], holdings: [], totals });
  await page.route('**/api/v1/portfolio/updates', route => route.fulfill({ json: { portfolios: [
    { portfolio_id: 1, name: 'Broker A', updates: {}, performance: perf(1) },
    { portfolio_id: 2, name: 'Broker B', updates: {}, performance: perf(2) },
  ] } }));
  await page.route('**/api/v1/portfolio/balance**', route => route.fulfill({ json: { portfolio_id: null, risk_level: 'Moderate',
    target: { equity: 70, debt: 20, cash: 5, gold: 5, max_stock: 20, max_sector: 35, is_default: true }, mix: { INR: { equity: 100 } },
    flags: [{ kind: 'stock', title: 'Example Ltd is 60% of all your portfolios', detail: 'Selling this much brings it to 20%.', currency: 'INR', ticker: 'EXAMPLE.NS', amount: 1000 }],
    plan: [{ action: 'sell', asset_class: 'equity', amount: 600, currency: 'INR', ticker: 'EXAMPLE.NS', name: 'Example Ltd', reason: 'over your company limit', gain: 50, held_in: ['Broker A', 'Broker B'] },
      { action: 'add', asset_class: 'debt', amount: 600, currency: 'INR', ticker: null, name: null, reason: 'below target', gain: null, held_in: [] }] } }));

  await page.goto('/portfolios');
  const all = page.getByRole('region', { name: 'Balance across all portfolios' });
  await expect(all).toContainText('Example Ltd is 60% of all your portfolios');
  await expect(all).toContainText('over your company limit · in Broker A, Broker B');
  await expect(all).toContainText('a debt fund or bond ETF');
});

test('a portfolio shows its mix against the target, a rebalancing plan, new money and a saved target', async ({ page }) => {
  await signedIn(page);
  const now = new Date().toISOString();
  await page.route('**/api/v1/portfolio/', route => route.fulfill({ json: { portfolios: [
    { id: 7, name: 'Core', description: null, initial_investment: 1000, positions: [], funds: [], created_at: now, updated_at: now }], total_count: 1 } }));
  await page.route('**/api/v1/portfolio/7/performance', route => route.fulfill({ json: { portfolio_id: 7, prices_as_of: now, weight_only_tickers: [],
    holdings: [{ kind: 'stock', ticker: 'EXAMPLE.NS', name: 'Example Ltd', sector: 'Banks', currency: 'INR', shares: 5, avg_cost: 100, price: 100,
      market_value: 500, cost_value: 500, unrealized_pnl: 0, unrealized_pnl_pct: 0, day_change: 0, weight_by_value: 50 }],
    totals: [{ currency: 'INR', market_value: 1000, cost_value: 1000, unrealized_pnl: 0, unrealized_pnl_pct: 0, day_change: 0, sector_allocation: {} }] } }));
  let target = { equity: 70, debt: 20, cash: 5, gold: 5, max_stock: 20, max_sector: 35, is_default: true };
  const requested: string[] = [];
  await page.route('**/api/v1/portfolio/7/balance**', route => {
    const money = new URL(route.request().url()).searchParams.get('new_money');
    requested.push(money ?? '');
    return route.fulfill({ json: { portfolio_id: 7, risk_level: 'Moderate', target, mix: { INR: { equity: 90, cash: 10 } },
      flags: [{ kind: 'stock', title: 'Example Ltd is 50% of this portfolio', detail: 'Selling this much brings it to 20%.', currency: 'INR', ticker: 'EXAMPLE.NS', amount: 375 }],
      plan: money ? [{ action: 'add', asset_class: 'debt', amount: 500, currency: 'INR', ticker: null, name: null, reason: 'below target', gain: null }]
        : [{ action: 'sell', asset_class: 'equity', amount: 200, currency: 'INR', ticker: 'EXAMPLE.NS', name: 'Example Ltd', reason: 'over your company limit', gain: 40 },
           { action: 'add', asset_class: 'debt', amount: 200, currency: 'INR', ticker: null, name: null, reason: 'below target', gain: null }] } });
  });
  let saved: unknown = null;
  await page.route('**/api/v1/portfolio/target-mix', route => {
    saved = route.request().postDataJSON();
    target = { ...(saved as typeof target), is_default: false };
    return route.fulfill({ json: target });
  });

  await page.goto('/portfolios/7');
  const balance = page.getByRole('region', { name: 'Balance check' });
  await expect(balance).toContainText('90% target 70%');
  await expect(balance).toContainText('starting point for a moderate investor');
  await expect(balance.getByRole('link', { name: 'Example Ltd is 50% of this portfolio' })).toHaveAttribute('href', '/research/EXAMPLE.NS');
  await expect(balance).toContainText('About ₹375.00');
  await expect(balance).toContainText('over your company limit');
  await expect(balance).toContainText('(gain ₹40.00)');
  await expect(balance).toContainText('a debt fund or bond ETF');
  await expect(balance).toContainText('import your tradebook for real figures');
  await expect(balance.getByRole('note')).toContainText('not investment advice');

  await balance.getByLabel('Adding new money?').fill('500');
  await balance.getByRole('button', { name: 'Update plan' }).click();
  await expect(balance).toContainText('your ₹500.00');
  await expect(balance).not.toContainText('over your company limit');
  expect(requested).toContain('500');

  await balance.getByRole('button', { name: 'Change target' }).click();
  const form = balance.getByRole('form', { name: 'Target mix' });
  await form.getByLabel('equity').fill('60');
  await expect(form).toContainText('Total 90%');
  await expect(form.getByRole('button', { name: 'Save target' })).toBeDisabled();
  await form.getByLabel('debt').fill('30');
  await form.getByRole('button', { name: 'Save target' }).click();
  await expect.poll(() => saved).toEqual({ equity: 60, debt: 30, cash: 5, gold: 5, max_stock: 20, max_sector: 35 });
  await expect(balance).toContainText('Your saved target');
});

test('a portfolio imports its tradebook and the plan shows the tax split, the wait hint and the total tax', async ({ page }) => {
  await signedIn(page);
  const now = new Date().toISOString();
  await page.route('**/api/v1/portfolio/', route => route.fulfill({ json: { portfolios: [
    { id: 7, name: 'Core', description: null, initial_investment: 1000, positions: [], funds: [], created_at: now, updated_at: now }], total_count: 1 } }));
  await page.route('**/api/v1/portfolio/7/performance', route => route.fulfill({ json: { portfolio_id: 7, prices_as_of: now, weight_only_tickers: [],
    holdings: [{ kind: 'stock', ticker: 'EXAMPLE.NS', name: 'Example Ltd', sector: 'Banks', currency: 'INR', shares: 5, avg_cost: 100, price: 100,
      market_value: 500, cost_value: 500, unrealized_pnl: 0, unrealized_pnl_pct: 0, day_change: 0, weight_by_value: 50 }],
    totals: [{ currency: 'INR', market_value: 1000, cost_value: 1000, unrealized_pnl: 0, unrealized_pnl_pct: 0, day_change: 0, sector_allocation: {} }] } }));
  let imported = false;
  await page.route('**/api/v1/portfolio/7/balance**', route => route.fulfill({ json: { portfolio_id: 7, risk_level: 'Moderate',
    target: { equity: 70, debt: 20, cash: 5, gold: 5, max_stock: 20, max_sector: 35, is_default: true }, mix: { INR: { equity: 100 } }, flags: [],
    plan_tax: imported ? 1250 : null, exemption_left: imported ? 100000 : null,
    plan: [{ action: 'sell', asset_class: 'equity', amount: 300, currency: 'INR', ticker: 'EXAMPLE.NS', name: 'Example Ltd', reason: 'long-term gain, taxed at 12.5%',
      gain: 60, short_term_gain: imported ? 10 : null, long_term_gain: imported ? 50 : null, wait_until: imported ? '2030-07-01' : null },
      { action: 'add', asset_class: 'debt', amount: 300, currency: 'INR', ticker: null, name: null, reason: 'below target', gain: null }] } }));
  let sent: { trades: unknown[] } | null = null;
  await page.route('**/api/v1/portfolio/7/trades', route => {
    if (route.request().method() === 'PUT') {
      sent = route.request().postDataJSON();
      imported = true;
      return route.fulfill({ json: { imported_at: now, trades: 2, first_trade: '2028-01-05', excluded: [], warnings: [], xirr: 14.2,
        gaps: [{ ticker: 'OTHER.NS', portfolio_shares: 10, tradebook_shares: 4 }] } });
    }
    return route.fulfill({ json: null });
  });

  await page.goto('/portfolios/7');
  const balance = page.getByRole('region', { name: 'Balance check' });
  await expect(balance).toContainText('import your tradebook for real figures');
  const tradebook = page.getByRole('region', { name: 'Tradebook' });
  await expect(tradebook).toContainText('assumes the worst');

  await tradebook.getByLabel('Tradebook files').setInputFiles({ name: 'tradebook.csv', mimeType: 'text/csv', buffer: Buffer.from(
    'symbol,trade_date,trade_type,quantity,price\nEXAMPLE,2028-01-05,buy,4,80\nEXAMPLE,2029-08-01,buy,1,90\n') });
  await expect(tradebook).toContainText('+14.20%');
  await expect(tradebook).toContainText('OTHER.NS: 10 held, 4 in the tradebook');
  expect(sent!.trades).toHaveLength(2);
  await expect(balance).toContainText('Short-term +₹10.00 · long-term +₹50.00');
  await expect(balance).toContainText('part turns long-term on');
  await expect(balance).toContainText('₹1,250');
  await expect(balance).toContainText('₹1,00,000 of long-term gains is still tax-free');  // Indian grouping, no paise from a lakh up
});

test('the balance check shows the biggest exposures counting what funds own', async ({ page }) => {
  await signedIn(page);
  const now = new Date().toISOString();
  await page.route('**/api/v1/portfolio/', route => route.fulfill({ json: { portfolios: [
    { id: 7, name: 'Core', description: null, initial_investment: 1000, positions: [], funds: [], created_at: now, updated_at: now }], total_count: 1 } }));
  await page.route('**/api/v1/portfolio/7/performance', route => route.fulfill({ json: { portfolio_id: 7, prices_as_of: now, weight_only_tickers: [],
    holdings: [{ kind: 'stock', ticker: 'EXAMPLE.NS', name: 'Example Ltd', sector: 'Banks', currency: 'INR', shares: 5, avg_cost: 100, price: 100,
      market_value: 500, cost_value: 500, unrealized_pnl: 0, unrealized_pnl_pct: 0, day_change: 0, weight_by_value: 50 }],
    totals: [{ currency: 'INR', market_value: 1000, cost_value: 1000, unrealized_pnl: 0, unrealized_pnl_pct: 0, day_change: 0, sector_allocation: {} }] } }));
  await page.route('**/api/v1/portfolio/7/balance**', route => route.fulfill({ json: { portfolio_id: 7, risk_level: 'Moderate',
    target: { equity: 70, debt: 20, cash: 5, gold: 5, max_stock: 20, max_sector: 35, is_default: true }, mix: { INR: { equity: 80, debt: 20 } },
    flags: [{ kind: 'stock', title: 'Example Ltd is 30% of this portfolio, counting your funds', detail: "That's ₹500 directly and ₹100 through 1 fund (Example Fund).", currency: 'INR', ticker: 'EXAMPLE.NS', amount: 100 }],
    plan: [], exposures: [
      { name: 'Example Ltd', ticker: 'EXAMPLE.NS', direct: 500, via_funds: 100, funds: ['Example Fund'], pct: 30 },
      { name: 'Unlisted Co', ticker: null, direct: 0, via_funds: 50, funds: ['Example Fund'], pct: 2.5 }],
    funds_looked_through: ['Example Fund'], funds_not_looked_through: ['Newer Fund'], holdings_as_of: '2030-01-31',
    overlaps: [{ fund_a: 'Example Fund - Direct Plan - Growth', fund_b: 'Twin Fund - Direct Plan - Growth', pct: 62.5, shared: ['Example Ltd', 'Other Ltd'] },
      { fund_a: 'Example Fund - Direct Plan - Growth', fund_b: 'Small Fund - Direct Plan - Growth', pct: 4, shared: ['Example Ltd'] }] } }));

  await page.goto('/portfolios/7');
  const balance = page.getByRole('region', { name: 'Balance check' });
  await expect(balance).toContainText('Example Ltd is 30% of this portfolio, counting your funds');
  const row = balance.getByRole('row', { name: /Example Ltd/ });
  await expect(row).toContainText('₹500.00');
  await expect(row).toContainText('₹100.00');
  await expect(row).toContainText('via Example Fund');
  await expect(balance.getByRole('row', { name: /Unlisted Co/ })).toContainText('2.5%');
  await expect(balance).toContainText('from portfolios published for');
  await expect(balance).toContainText('Not yet looked through: Newer Fund');
  await expect(balance).toContainText('Example Fund and Twin FundBoth own Example Ltd, Other Ltd62.5%');
  await expect(balance.getByText('62.5%')).toHaveClass(/text-q-warning/);
  await expect(balance.getByText('4.0%')).not.toHaveClass(/text-q-warning/);
});

test('a stock page shows your position across portfolios, and nothing when you hold none', async ({ page }) => {
  await signedIn(page);
  const now = new Date().toISOString();
  const holding = (shares: number, cost: number, mv: number, day: number) => ({ kind: 'stock', ticker: 'EXAMPLE.NS', name: 'Example Ltd',
    sector: null, currency: 'INR', shares, avg_cost: cost / shares, price: mv / shares, market_value: mv, cost_value: cost,
    unrealized_pnl: mv - cost, unrealized_pnl_pct: ((mv - cost) / cost) * 100, day_change: day, weight_by_value: null });
  const perf = (id: number, holdings: object[]) => ({ portfolio_id: id, prices_as_of: now, weight_only_tickers: [], holdings, totals: [] });
  await page.route('**/api/v1/portfolio/updates', route => route.fulfill({ json: { portfolios: [
    { portfolio_id: 1, name: 'Long term', updates: {}, performance: perf(1, [holding(10, 1000, 1200, 20)]) },
    { portfolio_id: 2, name: 'Trading', updates: {}, performance: perf(2, [holding(30, 3000, 2800, -10)]) },
  ] } }));

  await page.goto('/research/EXAMPLE.NS');
  const mine = page.getByRole('region', { name: 'Your position' });
  await expect(mine).toContainText('40 shares at ₹100.00 average cost');
  await expect(mine).toContainText('₹4,000');   // 1,200 + 2,800
  await expect(mine).toContainText('+₹10.00');     // 20 - 10 today
  await expect(mine).toContainText('₹0.00');       // +200 - 200: even overall
  await expect(mine.getByRole('link', { name: 'Trading' })).toHaveAttribute('href', '/portfolios/2');

  await page.goto('/research/OTHER.NS');
  await expect(page.getByRole('heading', { name: 'Key numbers' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Your position' })).toHaveCount(0);
});

test('an NSE stock page charts P/E against its median, with the EPS behind it, and P/B', async ({ page }) => {
  await signedIn(page);
  await page.route('**/api/v1/stocks/EXAMPLE.NS/valuation**', route => route.fulfill({ json: {
    ticker: 'EXAMPLE.NS', range: '5Y', weekly: true, median_pe: 25.1, note: 'EPS from NSE consolidated filings; prices from Yahoo, split-adjusted.',
    median_pb: 5,
    points: [{ date: '2025-12-15', pe: 24, eps: 15, pb: 5 }, { date: '2026-06-15', pe: null, eps: null, pb: 5.5 },
             { date: '2026-12-14', pe: 20.1, eps: 15.07, pb: 6 }],
  } }));
  await page.goto('/research/EXAMPLE.NS');
  await expect(page.getByText('20.1 now')).toBeVisible();
  await expect(page.getByText('median 25.1 over 5Y · 20% below')).toBeVisible();
  await expect(page.getByText(/EPS from NSE consolidated filings/)).toBeVisible();
  await page.getByRole('group', { name: 'Ratio' }).getByRole('button', { name: 'P/B' }).click();
  await expect(page.getByText('P/B ratio')).toBeVisible();
  await expect(page.getByText('6.0 now')).toBeVisible();
  await expect(page.getByText('median 5.0 over 5Y · 20% above')).toBeVisible();
  await expect(page.getByText(/no recent balance sheet/)).toBeVisible();
  await page.getByRole('group', { name: 'Ratio' }).getByRole('button', { name: 'P/E' }).click();

  await page.route('**/api/v1/stocks/EXAMPLE.NS/valuation**', route => route.fulfill({ json: {
    ticker: 'EXAMPLE.NS', range: '5Y', weekly: true, median_pe: 25.1,
    note: 'EPS from NSE consolidated filings. Dashed: NSE has no filing for the quarter after Dec 2024, so the year to Dec 2024 stands in until Mar 2026, left out of the median.',
    points: [{ date: '2025-01-13', pe: 24, eps: 15 }, { date: '2025-06-16', pe: 22, eps: 15, stand_in: true },
             { date: '2026-04-13', pe: 20.1, eps: 16 }],
  } }));
  await page.reload();
  await expect(page.getByText(/Dashed: NSE has no filing for the quarter after Dec 2024/)).toBeVisible();
  await expect(page.locator('.recharts-line path[stroke-dasharray="5 4"]')).toHaveCount(1);

  await page.goto('/research/NVDA');
  await expect(page.getByRole('heading', { name: 'Key numbers' })).toBeVisible();
  await expect(page.getByText('P/E ratio')).toHaveCount(0);  // NSE filings only
});

test('the verdict says what it means for you: owned or not, and how crowded its sector already is', async ({ page }) => {
  await signedIn(page);
  const verdict = (you: object) => ({ ticker: 'EXAMPLE.NS', verdict: 'Buy', final_score: 72, reasons: [], missing: [],
    user_risk_level: 'Moderate', basis: 'ai', pros: [], cons: [], you });
  const aggressive = { ...verdict(null), user_risk_level: 'Aggressive', you: null };
  await page.route('**/api/v1/recommendations/EXAMPLE.NS/verdict', route => route.fulfill({ json: verdict({
    action: "Keep, don't add", note: "It's already 24% of your portfolio, above your 20% limit for one company.", held: true,
    stock_pct: 24, sector: 'Technology', sector_pct: 30, max_stock: 20, max_sector: 35,
  }) }));
  await page.goto('/research/EXAMPLE.NS');
  const card = page.getByRole('region', { name: 'Verdict' });
  await expect(card.getByRole('heading', { name: "For you: Keep, don't add" })).toBeVisible();
  await expect(card.getByRole('heading', { name: 'Verdict for a moderate investor' })).toBeVisible();
  await card.getByText('What do the scores mean?').click();
  await expect(card.getByText('Higher means riskier, which is not the same as worse.')).toBeVisible();
  const sections = page.getByRole('navigation', { name: 'Sections of this page' });
  await sections.getByRole('link', { name: 'Research & filings' }).click();
  await expect(page).toHaveURL(/#s-research$/);
  await expect(page.locator('#s-research')).toBeInViewport();
  // the tapped link is the marked one, even where the last section can't scroll to the top
  await expect(sections.getByRole('link', { name: 'Research & filings' })).toHaveAttribute('aria-current', 'location');
  await sections.getByRole('link', { name: 'Charts' }).click();
  await expect(sections.getByRole('link', { name: 'Charts' })).toHaveAttribute('aria-current', 'location');
  await expect(card).toContainText('You own it');
  await expect(card.getByRole('listitem').filter({ hasText: 'This stock' })).toContainText('24% of your portfolio · limit 20% · over');
  await expect(card.getByRole('listitem').filter({ hasText: 'Technology' })).toContainText('30% of your portfolio · limit 35%');
  await expect(card.getByRole('link', { name: "portfolio's Balance check" })).toHaveAttribute('href', '/portfolios');

  await page.route('**/api/v1/recommendations/EXAMPLE.NS/verdict', route => route.fulfill({ json: verdict({
    action: 'Crowded sector', note: 'Rated Buy, but Technology is 41% of your portfolio, above your 35% limit.', held: false,
    stock_pct: 0, sector: 'Technology', sector_pct: 41, max_stock: 20, max_sector: 35,
  }) }));
  await page.reload();
  await expect(card.getByRole('heading', { name: 'For you: Crowded sector' })).toBeVisible();
  await expect(card).toContainText('Not in your portfolios');
  await expect(card.getByRole('listitem').filter({ hasText: 'This stock' })).toHaveCount(0);  // not owned: no stock share
  await expect(card.getByRole('listitem').filter({ hasText: 'Technology' })).toContainText('· over');

  await page.route('**/api/v1/recommendations/EXAMPLE.NS/verdict', route => route.fulfill({ json: aggressive }));
  await page.reload();
  await expect(card.getByRole('heading', { name: 'Verdict for an aggressive investor' })).toBeVisible();
  await expect(card.getByRole('heading', { name: /For you/ })).toHaveCount(0);  // no note: nothing about holdings
});

test('an NSE stock page charts quarterly sales and profit with the net margin', async ({ page }) => {
  await signedIn(page);
  const q = (quarter_end: string, revenue: number, profit: number, margin_pct: number, revenue_yoy_pct: number | null, profit_yoy_pct: number | null) =>
    ({ quarter_end, revenue, profit, margin_pct, revenue_yoy_pct, profit_yoy_pct });
  await page.route('**/api/v1/stocks/EXAMPLE.NS/results', route => route.fulfill({ json: {
    ticker: 'EXAMPLE.NS', consolidated: true,
    quarters: [q('2025-09-30', 1000e7, 100e7, 10, null, null), q('2025-12-31', 1100e7, -50e7, -4.5, null, null),
               q('2026-09-30', 1200e7, 150e7, 12.5, 20, 50)],
  } }));
  await page.goto('/research/EXAMPLE.NS');
  await expect(page.getByText('Sep 26: sales ₹1,200 Cr (+20% YoY) · profit ₹150 Cr (+50% YoY) · margin 12.5%')).toBeVisible();
  await expect(page.getByText(/From NSE consolidated quarterly filings/)).toBeVisible();
  await expect(page.locator('.recharts-bar-rectangle')).toHaveCount(6);  // sales and profit for three quarters

  await page.goto('/research/NVDA');
  await expect(page.getByRole('heading', { name: 'Key numbers' })).toBeVisible();
  await expect(page.getByText('Sales and profit')).toHaveCount(0);  // NSE filings only
});

test('a stock page lists its largest peers beside it, with the group median', async ({ page }) => {
  await signedIn(page);
  const row = (ticker: string, name: string, cap: number, pe: number | null) => ({
    ticker, name, market_cap: cap, pe_ratio: pe, roe_pct: 20, revenue_cagr_3y_pct: 8, profit_margin_pct: 12, dividend_yield_pct: null,
  });
  await page.route('**/api/v1/stocks/EXAMPLE.NS/peers', route => route.fulfill({ json: {
    group: 'IT Services', kind: 'industry', total: 12, medians: { pe_ratio: 24.5, roe_pct: 18 },
    rows: [row('EXAMPLE.NS', 'Example Ltd', 5e11, 30), row('BIGPEER.NS', 'Big Peer Ltd', 9e12, 22)],
  } }));
  await page.goto('/research/EXAMPLE.NS');
  const panel = page.getByRole('region', { name: 'Peers', exact: true });
  await expect(panel.getByText('Largest of 12 companies in its industry, IT Services')).toBeVisible();
  const table = panel.getByRole('region', { name: 'EXAMPLE and its peers' });
  await expect(table.getByRole('row')).toHaveCount(4);  // header, the stock, one peer, median
  await expect(table.getByRole('row').nth(1)).toContainText('₹50,000 Cr');
  await expect(table.getByRole('link', { name: 'BIGPEER' })).toHaveAttribute('href', '/research/BIGPEER.NS');
  await expect(table.getByRole('row').last()).toContainText('Median24.518.0%');
});

test('a stock page says what stands out against its sector, marked good or bad in words too', async ({ page }) => {
  await signedIn(page);
  await page.route('**/api/v1/stocks/EXAMPLE.NS/commentary', route => route.fulfill({ json: [
    { title: 'Cheaper than Technology peers', message: 'P/E of 17.5 against a median of 23.8 in Technology: 27% below.', mood: 'positive' },
    { title: 'Heavy borrowing', message: 'It owes 2.0 times its shareholders\' equity.', mood: 'negative' },
  ] }));
  await page.goto('/research/EXAMPLE.NS');
  const panel = page.getByRole('region', { name: 'What stands out' });
  await expect(panel.getByRole('listitem')).toHaveCount(2);
  await expect(panel.getByRole('listitem').first()).toContainText('Cheaper than Technology peers (good sign)P/E of 17.5 against a median of 23.8');
  await expect(panel.getByRole('listitem').last()).toContainText('Heavy borrowing (watch out)');

  await page.goto('/research/OTHER.NS');  // the catch-all answers {}: no lines
  await expect(page.getByRole('region', { name: 'What stands out' })).toContainText('Nothing stands out');
});

test('a stock page shows what you own of it through your funds, even with no shares held directly', async ({ page }) => {
  await signedIn(page);
  await page.route('**/api/v1/portfolio/updates', route => route.fulfill({ json: { portfolios: [] } }));
  await page.route('**/api/v1/portfolio/exposure/FUNDED.NS', route => route.fulfill({ json: { ticker: 'FUNDED.NS', via_funds: 1500,
    funds: [{ name: 'Example Fund - Direct Plan - Growth', amount: 1000, weight: 4.5 }, { name: 'Other Fund', amount: 500, weight: 2 }],
    holdings_as_of: '2030-01-31' } }));

  await page.goto('/research/FUNDED.NS');
  const mine = page.getByRole('region', { name: 'Your position' });
  await expect(mine).toContainText("You don't hold it directly, only through your funds");
  await expect(mine).toContainText('Through your funds: ₹1,500');
  await expect(mine).toContainText('Example Fund: ₹1,000 (4.5% of the fund)');
  await expect(mine).toContainText('From fund portfolios published for');
});

test('stock detail shows a price chart with range switching', async ({ page }) => {
  await signedIn(page);
  const ranges: string[] = [];
  await page.route('**/api/v1/stocks/AAPL/history**', route => {
    const range = new URL(route.request().url()).searchParams.get('range') ?? '';
    ranges.push(range);
    return route.fulfill({
      json: { ticker: 'AAPL', range, change_pct: range === '5Y' ? 140.1 : 12.5,
        points: [{ date: '2026-01-02', close: 300 }, { date: '2026-06-01', close: 337.5 }] },
    });
  });

  await page.goto('/research/AAPL');
  await expect(page.getByText('over 1Y')).toBeVisible();
  await expect(page.getByText('+12.50%')).toBeVisible();

  await page.getByRole('button', { name: '5Y' }).click();
  await expect(page.getByText('+140.10%')).toBeVisible();
  expect(ranges).toEqual(['1Y', '5Y']);
});

test('an NSE stock shows its shareholding pattern with quarter-on-quarter change', async ({ page }) => {
  await signedIn(page);
  await page.route('**/api/v1/stocks/TCS.NS/shareholding', route => route.fulfill({ json: [
    { quarter: '2026-09-30', promoter_pct: 71.77, fii_pct: 9.01, dii_pct: 13.57, mf_pct: 5.65, retail_pct: 5.65, shareholders: 2579099 },
    { quarter: '2026-06-30', promoter_pct: 71.77, fii_pct: 10.11, dii_pct: 12.4, mf_pct: 5.1, retail_pct: 5.72, shareholders: 2600000 },
  ] }));
  await page.goto('/research/TCS.NS');
  const card = page.getByRole('region', { name: 'Shareholding pattern' });
  await expect(card).toBeVisible();
  await expect(card.getByRole('row', { name: /Foreign institutions/ })).toContainText('-1.10');
  await expect(card.getByRole('row', { name: /Domestic institutions/ })).toContainText('+1.17');
  await expect(card).toContainText('25,79,099 shareholders');
});

test('a portfolio charts its return against the Nifty 50, and its value against what it cost', async ({ page }) => {
  await signedIn(page);
  const now = new Date().toISOString();
  await page.route('**/api/v1/portfolio/', route => route.fulfill({
    json: { portfolios: [{ id: 7, name: 'Core', description: null, initial_investment: 100000, positions: [], created_at: now, updated_at: now }], total_count: 1 },
  }));
  await page.route('**/api/v1/portfolio/7/performance', route => route.fulfill({ json: {
    portfolio_id: 7, prices_as_of: now, weight_only_tickers: [],
    holdings: [{ ticker: 'TCS.NS', name: 'TCS', sector: 'IT', currency: 'INR', shares: 2, avg_cost: 3500, price: 4000,
      market_value: 8000, cost_value: 7000, unrealized_pnl: 1000, unrealized_pnl_pct: 14.29, day_change: 0, weight_by_value: 100 }],
    totals: [{ currency: 'INR', market_value: 8000, cost_value: 7000, unrealized_pnl: 1000, unrealized_pnl_pct: 14.29, day_change: 0, sector_allocation: { IT: 100 } }],
  } }));
  await page.route('**/api/v1/portfolio/value-history**', route => route.fulfill({ json: [{ currency: 'INR', benchmark: 'Nifty 50', points: [
    { day: '2026-12-01', value: 7000, invested: 7000, growth: 100, benchmark: 100 },
    { day: '2026-12-02', value: 8000, invested: 7000, growth: 114.29, benchmark: 102.5 },
  ] }] }));
  await page.goto('/portfolios/7');
  const card = page.getByRole('region', { name: 'Value over time' });
  await expect(card).toContainText('+14.29%');
  await expect(card).toContainText("against Nifty 50's +2.50%");
  await card.getByRole('button', { name: 'Value', exact: true }).click();
  await expect(card).toContainText('What the holdings were worth each day');
});

test('regular-plan funds show what they cost against their direct twin', async ({ page }) => {
  await signedIn(page);
  const now = new Date().toISOString();
  await page.route('**/api/v1/portfolio/', route => route.fulfill({ json: { portfolios: [
    { id: 1, name: 'Main', description: null, initial_investment: 0, positions: [], funds: [], created_at: now, updated_at: now }], total_count: 1 } }));
  await page.route('**/api/v1/portfolio/updates', route => route.fulfill({ json: { portfolios: [{ portfolio_id: 1, name: 'Main', updates: {},
    performance: { portfolio_id: 1, prices_as_of: now, weight_only_tickers: [], holdings: [], totals: [{ currency: 'INR', market_value: 100000,
      cost_value: 80000, unrealized_pnl: 20000, unrealized_pnl_pct: 25, day_change: 0, sector_allocation: {} }] } }] } }));
  await page.route('**/api/v1/portfolio/direct-savings', route => route.fulfill({ json: {
    switches: [{ code: '1', name: 'Example Mid Cap Fund - Regular Plan - Growth', value: 100000, gain: 20000, direct_code: '2',
      direct_name: 'Example Mid Cap Fund - Direct Plan - Growth', years: 3, regular_return: 18, direct_return: 19.2, cost_per_year: 1200, held_in: ['Main'] }],
    cost_per_year: 1200, unchecked: ['Example Lonely Fund - Regular Plan - Growth'] } }));
  await page.goto('/portfolios');
  const card = page.getByRole('region', { name: 'Regular plans vs Direct' });
  await expect(card).toContainText(/costs about ₹1,200(\.00)? a year/);
  await expect(card.getByRole('row', { name: /Example Mid Cap Fund/ })).toContainText('3 years: 18.0% a year Regular vs 19.2% Direct · in Main');
  await expect(card).toContainText('No Direct plan to compare yet: Example Lonely Fund');
});

test('savings outside the portfolios can be added, and only FDs, PPF and EPF ask for a rate', async ({ page }) => {
  await signedIn(page);
  const saved: unknown[] = [];
  await page.route('**/api/v1/assets/', async route => {
    if (route.request().method() === 'POST') {
      saved.push(route.request().postDataJSON());
      return route.fulfill({ status: 201, json: {} });
    }
    return route.fulfill({ json: { total: saved.length ? 107000 : 0, by_class: {}, assets: saved.length ? [
      { id: 1, kind: 'fd', name: 'Example FD', amount: 100000, as_of: '2025-12-14', rate_pct: 7, matures_on: '2027-03-01', asset_class: 'debt', value: 107000, tracks_gold: false },
      { id: 2, kind: 'gold', name: 'Example coins', amount: 50000, as_of: '2025-12-14', rate_pct: null, matures_on: null, asset_class: 'gold', value: 62500, tracks_gold: true }] : [] } });
  });
  await page.goto('/portfolios');
  const card = page.getByRole('region', { name: 'Other savings' });
  const form = card.getByRole('form', { name: 'Add a saving' });
  await form.getByLabel('Name').fill('Example FD');
  await form.getByLabel('Amount').fill('100000');
  await form.getByLabel('Interest a year').fill('7');
  await form.getByLabel('Matures on').fill('2027-03-01');
  await form.getByRole('button', { name: 'Add' }).click();
  await expect(card.getByRole('row', { name: /Example FD/ })).toContainText('₹1,07,000');
  expect(saved[0]).toMatchObject({ kind: 'fd', name: 'Example FD', amount: 100000, rate_pct: 7, matures_on: '2027-03-01' });
  await expect(card.getByRole('row', { name: /Example FD/ })).toContainText('matures 1 Mar 2027');
  await expect(card.getByRole('row', { name: /Example coins/ })).toContainText("at today's gold price");
  await card.getByLabel('Kind').click();
  await page.getByRole('option', { name: 'Cash' }).click();
  await expect(form.getByLabel('Interest a year')).toHaveCount(0);
  await expect(form.getByLabel('Matures on')).toHaveCount(0);  // cash doesn't mature
});
