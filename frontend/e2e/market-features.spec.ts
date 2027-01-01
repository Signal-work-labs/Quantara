import { test, expect, type Page } from '@playwright/test';

async function signedIn(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('quantara_user', JSON.stringify({ id: '1', email: 'analyst@quantara.com' }));
  });
  await page.route('**/api/v1/**', route => route.fulfill({ json: {} }));
  await page.route('**/api/v1/watchlist/**', route =>
    route.fulfill({ json: route.request().url().includes('alerts') ? { alerts: [], unread_count: 0 } : { items: [{ ticker: 'TCS.NS' }] } })
  );
  await page.route('**/api/v1/stocks/search**', route => route.fulfill({ json: { stocks: [], total_count: 0 } }));
  await page.route('**/api/v1/auth/refresh', route => route.fulfill({ json: { access_token: 'tok' } }));
  await page.route('**/api/v1/alerts/reminders/**', route => route.fulfill({ json: [] }));
}

test('markets shows live sections and says when a feed is down', async ({ page }) => {
  await signedIn(page);
  await page.route('**/api/v1/market/overview', route => route.fulfill({ json: {
    indices: [{ name: 'NIFTY 50', last: 25044.65, change: 58, change_pct: 0.23 }],
    sector_indices: [{ name: 'NIFTY IT', last: 100, change: 1, change_pct: 1 }],
    breadth: { advances: 231, declines: 266, unchanged: 4 },
    flows: null,
    gainers: [{ ticker: 'TCS.NS', name: 'TCS', price: 3000, change_pct: 2.5 }],
    losers: [], sectors: [{ sector: 'Technology', stocks: 20, avg_change_pct: 0.5, avg_pe: 28.1 }],
  } }));
  await page.route('**/api/v1/market/themes', route => route.fulfill({ json: [
    { name: 'Defence', avg_change_pct: 1.1, members: [{ ticker: 'HAL.NS', name: 'HAL', change_pct: 1.1, return_1y_pct: null }] },
  ] }));
  await page.goto('/markets');
  await expect(page.getByText('25,044.65')).toBeVisible();
  await expect(page.getByText('231 up')).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: 'Some NSE data is unavailable right now' })).toContainText('Institutional flows will be back');
  await expect(page.getByRole('region', { name: 'Top gainers' }).getByRole('link', { name: /^TCS/ })).toHaveAttribute('href', '/research/TCS.NS');
  await page.getByText('Defence').click();
  await expect(page.getByRole('link', { name: 'HAL', exact: true })).toBeVisible();
});

test('events filter to the watchlist and switch tabs', async ({ page }) => {
  await signedIn(page);
  await page.route('**/api/v1/market/events', route => route.fulfill({ json: {
    earnings: [
      { ticker: 'TCS.NS', company: 'Tata Consultancy', date: '2026-11-20', detail: null },
      { ticker: 'XYZ.NS', company: 'Xyz Ltd', date: '2026-11-21', detail: null },
    ],
    corporate_actions: [{ ticker: 'ITC.NS', company: 'ITC', subject: 'Dividend - Rs 5', kind: 'Dividend', ex_date: '2026-11-12', record_date: null }],
    ipos: null,
  } }));
  await page.goto('/events');
  const events = page.getByRole('region', { name: 'Upcoming results' });
  await expect(events.getByText('Xyz Ltd')).toBeVisible();
  await page.getByLabel('Holdings and watchlist only').check();
  await expect(events.getByText('Xyz Ltd')).toHaveCount(0);
  await expect(events.getByText('Tata Consultancy')).toBeVisible();
  await page.getByLabel('Holdings and watchlist only').uncheck();
  await page.getByLabel('Search events by stock or company').fill('xyz');  // by company name or ticker
  await expect(events.getByText('Tata Consultancy')).toHaveCount(0);
  await expect(events.getByText('Xyz Ltd')).toBeVisible();
  await page.getByLabel('Search events by stock or company').fill('');
  await page.getByRole('button', { name: 'Corporate actions' }).click();
  const actions = page.getByRole('region', { name: 'Corporate actions' });
  await expect(actions.getByRole('row', { name: /Dividend - ₹5/ })).toContainText('ITC');
  await expect(page.getByRole('button', { name: 'IPOs' })).toHaveCount(0);  // IPOs moved to their own page
});

test('events put your holdings first and set a reminder the afternoon before', async ({ page }) => {
  await signedIn(page);
  const soon = new Date(Date.now() + 5 * 86400e3).toISOString().slice(0, 10);
  await page.route('**/api/v1/portfolio/', route => route.fulfill({ json: { portfolios: [
    { id: 1, name: 'Main', positions: [{ ticker: 'EXAMPLE.NS', shares: 10, weight: 1, cost_basis: 100 }] },
  ] } }));
  await page.route('**/api/v1/market/events', route => route.fulfill({ json: {
    earnings: [
      { ticker: 'EXAMPLE.NS', company: 'Example Industries Limited', date: soon, detail: null },
      { ticker: 'OTHER.NS', company: 'Other Co', date: soon, detail: null },
    ],
    corporate_actions: [], ipos: [],
  } }));
  const reminders: unknown[] = [];
  await page.route('**/api/v1/alerts/reminders/**', async route => {
    if (route.request().method() === 'POST') {
      reminders.push({ id: 5, sent_at: null, ...route.request().postDataJSON() });
      return route.fulfill({ status: 201, json: reminders[0] });
    }
    return route.fulfill({ json: reminders });
  });
  await page.goto('/events');
  const mine = page.getByRole('region', { name: 'Your holdings' });
  await expect(mine.getByRole('row', { name: /EXAMPLE/ })).toContainText('Example Industries Limited');
  await expect(mine.getByText('Other Co')).toHaveCount(0);
  await mine.getByRole('button', { name: /Set reminder: Example Industries Limited: results board meeting/ }).click();
  await expect(mine.getByRole('button', { name: /Remove reminder/ })).toHaveText('Reminder set');
  expect(reminders[0]).toMatchObject({ ticker: 'EXAMPLE.NS', kind: 'results', event_date: soon });
});

test('calculators compute known values and reject bad input', async ({ page }) => {
  await signedIn(page);
  await page.goto('/calculators');
  await expect(page.getByText('₹23,23,391')).toBeVisible(); // 10k a month, 12%, 10 years
  await page.getByRole('button', { name: 'Lumpsum' }).click();
  await expect(page.getByText('₹3,10,585')).toBeVisible();
  await page.getByLabel('Years').fill('0');
  await expect(page.getByText('Enter valid values')).toBeVisible();
  await page.getByRole('button', { name: 'CAGR' }).click();
  await expect(page.getByText('20.11%')).toBeVisible();
});

test('the retirement calculator says where its SIP goes', async ({ page }) => {
  await signedIn(page);
  const asked: URLSearchParams[] = [];
  await page.route('**/api/v1/portfolio/sip-plan**', route => {
    asked.push(new URL(route.request().url()).searchParams);
    return route.fulfill({ json: {
      monthly: 1000, years: 30, basis: 'your saved target mix',
      target: { equity: 70, debt: 20, cash: 5, gold: 5, max_stock: 20, max_sector: 35, is_default: false, basis: null },
      classes: [
        { asset_class: 'equity', target_pct: 70, amount: 0, picks: [], suggestions: [],
          skipped: [{ kind: 'fund', code: '2', name: 'Lagging Flexi Fund - Direct Plan - Growth', amount: 0, return_pct: 9, peer_median: 12, years: 3, peers: 'flexi cap funds' }] },
        { asset_class: 'debt', target_pct: 20, amount: 600, skipped: [], suggestions: [],
          picks: [{ kind: 'fund', code: '1', name: 'Example Bond Fund - Direct Plan - Growth', amount: 600, return_pct: 7.5, peer_median: 7.1, years: 3, peers: 'corporate bond funds', overlap: '64% the same stocks as Twin Bond Fund' }] },
        { asset_class: 'gold', target_pct: 5, amount: 400, picks: [], skipped: [],
          suggestions: [{ kind: 'fund', code: '3', name: 'Example Gold Fund - Direct Plan - Growth', amount: 0, return_pct: 18, peer_median: 17, years: 3, peers: 'gold funds' }] },
      ],
    } });
  });
  await page.goto('/calculators');
  await expect(page.getByRole('region', { name: 'Where to put the SIP' })).toHaveCount(0);  // only under the Retirement calculator
  await page.getByRole('button', { name: 'Retirement' }).click();
  const panel = page.getByRole('region', { name: 'Where to put the SIP' });
  await expect(panel).toContainText('Example Bond Fund · 3 years: 7.5% a year vs 7.1% for corporate bond funds64% the same stocks as Twin Bond Fund: one of the two is enough₹600.00');
  await expect(panel.getByText('Nothing this month: you already hold enough equity.')).toBeVisible();
  await expect(panel).toContainText('Nothing new for what lags its peers: Lagging Flexi Fund (3 years: 9.0% a year vs 12.0% for flexi cap funds).');
  await expect(panel).toContainText('None of your gold funds keeps up with its peers. Funds worth a look:Example Gold Fund · 3 years: 18.0% a year');
  expect(asked[0].get('years')).toBe('30');
  expect(Number(asked[0].get('monthly'))).toBeGreaterThan(0);
  await page.getByLabel('Retirement age').fill('25');  // before your current age: no plan asked for
  await expect(panel).toHaveCount(0);
});

test('a saved retirement goal fills the calculator and says whether you are on track', async ({ page }) => {
  await signedIn(page);
  const goal = { age: 40, retire_age: 60, life_age: 85, expense: 50000, inflation: 6, pre_return: 12, post_return: 8,
                 monthly_now: 10000, saved_on: '2026-01-01' };
  const saved: unknown[] = [];
  const asked: URLSearchParams[] = [];
  await page.route('**/api/v1/portfolio/retirement-goal', route => {
    if (route.request().method() === 'PUT') saved.push(route.request().postDataJSON());
    return route.fulfill({ json: { goal, invested: 1000000 } });
  });
  await page.route('**/api/v1/portfolio/sip-plan**', route => {
    asked.push(new URL(route.request().url()).searchParams);
    return route.fulfill({ json: { monthly: 1, years: 20, basis: 'x', target: {}, classes: [] } });
  });
  await page.goto('/calculators');
  await page.getByRole('button', { name: 'Retirement' }).click();
  await expect(page.getByLabel('Current age')).toHaveValue('40');
  await expect(page.getByLabel('You invest each month now (₹)')).toHaveValue('10000');
  const panel = page.getByRole('region', { name: 'Your progress' });
  await expect(panel).toContainText('Counting ₹10,00,000 you hold across your portfolios today');
  await expect(panel).toContainText('Behind');
  await expect(panel).toContainText("At ₹10,000 a month you'd have about ₹2,08,84,033 at 60, ₹1,75,76,700 short of ₹3,84,60,733. "
    + 'Investing ₹27,592 a month gets you there, ₹17,592 more than now.');
  await expect.poll(() => asked.at(-1)?.get('monthly')).toBe('27592');  // the SIP plan places what closes the gap

  await page.getByLabel('You invest each month now (₹)').fill('30000');
  await expect(panel).toContainText('On track');
  await panel.getByRole('button', { name: 'Update my goal' }).click();
  await expect.poll(() => saved.length).toBe(1);
  expect(saved[0]).toMatchObject({ age: 40, retire_age: 60, monthly_now: 30000 });
});

test('every chat is saved privately, and shared with signed-in users only on request', async ({ page }) => {
  await signedIn(page);
  await page.route('**/api/v1/chat/stream', route => route.fulfill({ body: 'Moderate risk.', contentType: 'text/plain' }));
  const saves: { method: string; url: string; body: { messages: unknown[] } }[] = [];
  await page.route('**/api/v1/chat/saved**', route => {
    saves.push({ method: route.request().method(), url: route.request().url(), body: route.request().postDataJSON() });
    return route.fulfill({ json: { token: 'tok123' } });
  });
  const shares: { listed?: boolean; token?: string | null }[] = [];
  await page.route('**/api/v1/chat/share', route => {
    shares.push(route.request().postDataJSON());
    return route.fulfill({ json: { token: 'tok123', messages: [], created_at: '2026-11-10T00:00:00', listed: true } });
  });
  await page.goto('/calculators');
  await page.getByRole('button', { name: 'Open Kosh, the research assistant' }).click();
  await page.getByLabel('Message').fill('Is TCS risky?');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('Moderate risk.')).toBeVisible();
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0].method).toBe('POST');
  expect(saves[0].body.messages).toHaveLength(2);

  await page.getByLabel('Message').fill('And INFY?');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => saves.length).toBe(2);
  expect(saves[1].method).toBe('PUT');  // the same saved chat, updated
  expect(saves[1].url).toMatch(/\/chat\/saved\/tok123$/);

  await page.getByRole('button', { name: 'Share this chat' }).click();
  expect(shares).toEqual([]);  // the warning comes first
  await expect(page.getByText("It's never readable without signing in")).toBeVisible();
  await page.getByRole('button', { name: 'Share with Quantara users' }).click();
  await expect(page.getByLabel('Share link')).toHaveValue(/\/shared\/tok123$/);
  expect(shares[0]).toMatchObject({ listed: true, token: 'tok123' });
  await page.getByRole('button', { name: 'Stop sharing' }).click();
  await expect.poll(() => shares.length).toBe(2);
  expect(shares[1]).toMatchObject({ listed: false, token: 'tok123' });  // unshared, not deleted
});

test('a chat link needs signing in', async ({ page }) => {
  await page.route('**/api/v1/**', route => route.fulfill({ status: 401, json: { detail: 'no' } }));
  await page.goto('/shared/abc');
  await expect(page).toHaveURL(/\/login/);
});

test('saved screens restore their filters', async ({ page }) => {
  await signedIn(page);
  await page.route('**/api/v1/screens/', route => route.fulfill({ json: [
    { id: 1, name: 'My value', filters: { roe_min: '18', market_cap_min_cr: '5000', _market: 'india', _pe: '30', _beta: '1.5', _signals: '', _group: 'industry:Information Technology' }, sort: '-roe' },
  ] }));
  await page.route('**/api/v1/stocks/groups', route => route.fulfill({ json: {
    sectors: [{ name: 'Technology', count: 138 }], industries: [{ name: 'Information Technology', count: 39 }],
  } }));
  const searches: URL[] = [];
  await page.route('**/api/v1/stocks/search**', route => {
    searches.push(new URL(route.request().url()));
    return route.fulfill({ json: { stocks: [], total_count: 0 } });
  });
  await page.goto('/explorer');
  await page.getByRole('button', { name: 'My value', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Filters/ })).toContainText('5');  // industry, ROE, market cap, P/E, beta
  await expect.poll(() => searches.at(-1)?.searchParams.get('industry')).toBe('Information Technology');
  expect(searches.at(-1)?.searchParams.get('market_cap_min_cr')).toBe('5000');
  await page.getByRole('button', { name: /^Filters/ }).click();
  const filters = page.getByRole('dialog', { name: 'Filters' });
  await expect(filters.getByRole('combobox', { name: 'Industry or sector' })).toContainText('Information Technology');
  await expect(filters.getByLabel('Min ROE %')).toHaveValue('18');
  await expect(filters.getByRole('slider', { name: 'Max P/E' })).toHaveAttribute('aria-valuenow', '30');
  await page.keyboard.press('Escape');
  await expect(filters).toHaveCount(0);
});


test('saving a screen records what it shows, and its record reads against the Nifty', async ({ page }) => {
  await signedIn(page);
  let saved: { tickers?: string[] } | null = null;
  await page.route('**/api/v1/screens/', route => {
    if (route.request().method() === 'POST') { saved = route.request().postDataJSON(); return route.fulfill({ json: { id: 2 } }); }
    return route.fulfill({ json: [{ id: 1, name: 'Followed', filters: {}, sort: '', tracking_since: '2026-11-02T10:00:00' }] });
  });
  await page.route('**/api/v1/screens/1/performance', route => route.fulfill({ json: {
    since: '2026-11-02T10:00:00', average_return_pct: 6.5, nifty_return_pct: 2.1,
    stocks: [{ ticker: 'EXAMPLE.NS', name: 'Example Foods', price_then: 100, price_now: 113, return_pct: 13 }],
  } }));
  await page.route('**/api/v1/stocks/search**', route => route.fulfill({ json: { total_count: 2, stocks: [
    { ticker: 'EXAMPLE.NS', name: 'Example Foods', price: '₹113.00', cap: '₹1,000 Cr', risk: 40, signal: 'Neutral', status: 'up', pe: 20, beta: 1, tracked: true },
    { ticker: 'LISTED.NS', name: 'Listed only', price: 'N/A', cap: 'N/A', risk: null, signal: 'Unrated', status: 'neutral', pe: null, beta: null, tracked: false },
  ] } }));
  await page.goto('/explorer');
  await page.getByRole('button', { name: 'How Followed has done' }).click();
  const record = page.getByRole('dialog', { name: /Followed: since 2 Nov 2026/ });
  await expect(record).toContainText('6.5');
  await expect(record).toContainText('2.1');
  await expect(record.getByRole('row', { name: /Example Foods/ })).toContainText('13');
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: /^Filters/ }).click();
  await page.getByLabel('Name for this screen').fill('New one');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(() => saved?.tickers).toEqual(['EXAMPLE.NS']);  // untracked listings have no price to follow
});

test('an IPO can be analysed with a clear call, pros and cons', async ({ page }) => {
  await signedIn(page);
  await page.route('**/api/v1/market/events', route => route.fulfill({ json: {
    earnings: [], corporate_actions: [],
    ipos: [{ symbol: 'STEEL', company: 'Steel Co Limited', status: 'Open', start_date: '2026-11-10', end_date: '2026-11-12', listing_date: null, price: 'Rs.78 to Rs.82', segment: 'EQ', subscribed_times: 3.2, filing_id: '106002' }],
  } }));
  let asked = '';
  await page.route('**/api/v1/market/ipos/STEEL/analysis**', route => { asked = route.request().url(); return route.fulfill({ json: {
    issue: { company: 'Steel Co Limited', industry: 'Steel', price_range: 'Rs. 78 to Rs. 82', lot: '182 Equity Shares', fresh_issue_crore: 183.06, offer_for_sale_crore: null, offer_for_sale_share: 0, subscription: { qib: 35.5, total: 60.8 }, rhp_url: 'https://nsearchives.nseindia.com/content/ipo/RHP_STEEL.zip',
      valuation_worked_out: { pe_at_upper_price: 20, peers_median_pe: 32, peers_with_pe: 2, period: 'Fiscal 2026' } },
    summary: 'Makes coated steel.', financials: 'Revenue up 20% a year.', valuation: '19.5x vs peers at 28x.',
    pros: ['Institutions bid 35.5x their quota'], cons: ['Cyclical demand'],
    recommendation: 'Apply', reasoning: 'Cheaper than peers with strong demand.', confidence: 72, read_prospectus: true,
  } }); });
  await page.route('**/api/v1/market/ipos/STEEL/issue**', route => route.fulfill({ json: { lot_shares: 182, timeline: [], subscription: { qib: 35.5, total: 60.8 } } }));
  await page.goto('/events?tab=ipos');  // old link: IPOs moved under Markets
  await expect(page).toHaveURL(/\/ipos$/);
  await page.getByLabel('Search IPOs').fill('steel');
  await page.getByRole('link', { name: 'Steel Co Limited' }).click();
  await expect(page).toHaveURL(/\/ipos\/STEEL\?series=EQ$/);
  await expect(page.getByRole('heading', { name: 'Steel Co Limited' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'The issue' })).toContainText('subscribed 3.2x');
  await expect(page.getByText('Cheaper than peers with strong demand.')).toBeVisible();
  await expect(page.getByText('Institutions bid 35.5x their quota')).toBeVisible();
  await expect(page.getByText('Qualified', { exact: false })).toHaveCount(0);
  const subs = page.getByRole('region', { name: 'Subscription by category' });
  await expect(subs.getByRole('row', { name: /Institutions \(QIB\)/ })).toContainText('35.5x');
  await expect(subs.getByRole('row', { name: /Total/ })).toContainText('60.8x');
  await expect(page.getByText("P/E 20.0 at the upper price (Fiscal 2026 EPS), against 32.0 for its 2 listed peers' median")).toBeVisible();
  expect(asked).toContain('series=EQ');
  expect(asked).toContain('filing_id=106002');  // so a cached prospectus read gives the P/E
});


test('filings feed filters by category and search', async ({ page }) => {
  await signedIn(page);
  await page.route('**/api/v1/market/filings**', route => route.fulfill({ json: [
    { ticker: 'COCHINSHIP.NS', company: 'Cochin Shipyard Limited', category: 'Updates', summary: 'Receipt of order for refit of a naval vessel.', filed_at: '2026-11-11 14:20:42', pdf_url: 'https://nsearchives.nseindia.com/a.pdf' },
    { ticker: 'TCS.NS', company: 'Tata Consultancy Services', category: 'Press Release', summary: 'Partnership announced.', filed_at: '2026-11-11 13:00:00', pdf_url: null },
  ] }));
  await page.goto('/filings');
  await expect(page.getByText('Receipt of order for refit of a naval vessel.')).toBeVisible();
  await page.getByRole('button', { name: /Press Release/ }).click();
  await expect(page.getByText('Receipt of order for refit')).toHaveCount(0);
  await expect(page.getByText('Partnership announced.')).toBeVisible();
  await page.getByRole('button', { name: /Press Release/ }).click();
  await page.getByLabel('Search filings').fill('naval');
  await expect(page.getByText('Partnership announced.')).toHaveCount(0);
});

test('filings on your stocks show the AI headline, key point and sentiment', async ({ page }) => {
  await signedIn(page);
  await page.route('**/api/v1/market/filings**', route => route.fulfill({ json: [
    { ticker: 'EXLABS.NS', company: 'Example Labs Ltd', category: 'Partnership/JV', summary: 'Press Release', filed_at: '2026-11-11 14:20:42',
      pdf_url: 'https://www.bseindia.com/a.pdf', headline: 'Example Labs extends a media partnership', hook: 'Zero downtime through a major tournament',
      sentiment: 'Positive', ai_summary: 'The multi-year partnership continues.' },
    { ticker: 'OTHER.NS', company: 'Other Co', category: 'General Updates', summary: 'Trading window closure.', filed_at: '2026-11-11 13:00:00', pdf_url: null },
  ] }));
  await page.goto('/filings');
  await expect(page.getByText('Example Labs extends a media partnership')).toBeVisible();
  await expect(page.getByText('Zero downtime through a major tournament')).toBeVisible();
  await expect(page.getByText('Positive', { exact: true })).toBeVisible();
  await expect(page.getByText('The multi-year partnership continues.')).toBeVisible();
  await expect(page.getByText('Trading window closure.')).toBeVisible(); // no summary: the exchange subject as before
  await page.getByLabel('Search filings').fill('tournament');
  await expect(page.getByText('Trading window closure.')).toHaveCount(0);
});

test('any filing can be summarised on request', async ({ page }) => {
  await signedIn(page);
  const plain = { id: 7, ticker: 'OTHER.NS', company: 'Other Co', category: 'General Updates', summary: 'Outcome of board meeting', filed_at: '2026-11-11 13:00:00', pdf_url: 'https://www.bseindia.com/c.pdf' };
  await page.route('**/api/v1/market/filings**', route => route.fulfill({ json: [plain] }));
  await page.route('**/api/v1/market/filings/7/summary', route => route.fulfill({ json: {
    ...plain, category: 'Financial Results', headline: 'Other Co posts its results', hook: 'Profit up 12%', sentiment: 'Positive', ai_summary: 'Revenue rose.' } }));
  await page.goto('/filings');
  await page.getByRole('button', { name: 'Summarise' }).click();
  await expect(page.getByText('Other Co posts its results')).toBeVisible();
  await expect(page.getByText('Profit up 12%')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Summarise' })).toHaveCount(0);
});

test('declared results show growth and leaderboards', async ({ page }) => {
  await signedIn(page);
  await page.route('**/api/v1/market/events', route => route.fulfill({ json: { earnings: [], corporate_actions: [], ipos: [] } }));
  const r = (ticker: string, profit: number, yoy: number) => ({ ticker, name: ticker, sector: 'Technology', market_cap: 1e12, quarter_end: '2026-09-30', filed_at: '2026-10-09T06:36:12', consolidated: true,
    revenue: 7.3188e11, profit, eps: 38.4, revenue_yoy_pct: 8.2, profit_yoy_pct: yoy, revenue_qoq_pct: 1.2, profit_qoq_pct: 2.0, pdf_url: null });
  await page.route('**/api/v1/market/earnings**', route => route.fulfill({ json: [r('TCS.NS', 1.3934e11, 12.5), r('WEAK.NS', 2e9, -30), r('TINY.NS', 1e6, 900)] }));
  await page.goto('/events');
  await page.getByRole('button', { name: 'Declared results' }).click();
  await expect(page.getByText('₹73,188 Cr').first()).toBeVisible();
  const growth = page.locator('div', { has: page.getByRole('heading', { name: 'Biggest profit growth (YoY)' }) }).last();
  await expect(growth.getByRole('link', { name: 'TCS' })).toBeVisible();
  await expect(growth.getByRole('link', { name: 'TINY' })).toHaveCount(0); // profit under ₹10 Cr
});

test('concalls list transcripts and open an AI summary', async ({ page }) => {
  await signedIn(page);
  const call = (ticker: string, kind: string, summary: string) => ({
    ticker, company: `${ticker.replace(".NS", "")} Ltd`, kind, summary, filed_at: '2026-11-12 11:20:33', pdf_url: `https://nsearchives.nseindia.com/corporate/${ticker}.pdf`,
  });
  await page.route('**/api/v1/market/concalls?**', route => route.fulfill({ json: [
    call('SBCL.NS', 'transcript', 'Transcript of earnings call -Q2 FY 2026-27'),
    call('SHILCTECH.NS', 'schedule', 'Schedule of meet'),
  ] }));
  await page.route('**/api/v1/market/concalls/SBCL/summary', route => route.fulfill({ json: {
    ...call('SBCL.NS', 'transcript', 'Revenue grew on export demand.'), quarter: 'Q2 FY27', tone: 'Positive',
    guidance: '20% revenue growth next year.', highlights: ['Exports up 30%'], concerns: ['Copper prices'],
    segments: [{ name: 'Cables', revenue: 'Rs 410 Cr', growth: '+18% YoY', margin: '' }],
    kpis: [{ name: 'Order book', value: 'Rs 1,200 Cr', change: 'up from Rs 950 Cr' }],
  } }));
  await page.goto('/concalls');
  await expect(page.getByText('SBCL Ltd')).toBeVisible();
  await expect(page.getByText('SHILCTECH Ltd')).toHaveCount(0);  // transcripts tab by default
  await page.getByRole('button', { name: /^All/ }).click();
  await expect(page.getByText('SHILCTECH Ltd')).toBeVisible();
  await page.getByRole('button', { name: 'AI summary' }).click();
  await expect(page.getByText('Positive tone')).toBeVisible();
  await expect(page.getByText('20% revenue growth next year.')).toBeVisible();
  await expect(page.getByText('Copper prices')).toBeVisible();
  const segment = page.getByRole('row', { name: /Cables/ });
  await expect(segment).toContainText('₹410 Cr');
  await expect(segment).toContainText('+18% YoY');
  await expect(segment.getByRole('cell').last()).toHaveText('–');  // margin not given
  await expect(page.getByText('Order book')).toBeVisible();
  await expect(page.getByText(/₹1,200 Cr · up from ₹950 Cr/)).toBeVisible();
});

test('deals filter by investor and side, with totals', async ({ page }) => {
  await signedIn(page);
  const deal = (ticker: string, client: string, side: string, value: number) => ({
    ticker, company: `${ticker.replace(".NS", "")} Ltd`, deal_date: '2026-11-11', kind: 'block', client, side, quantity: 1000, price: value / 1000, value,
  });
  await page.route('**/api/v1/market/deals?**', route => route.fulfill({ json: [
    deal('CPPLUS.NS', 'MOTILAL OSWAL MUTUAL FUND', 'BUY', 349_000_000),
    deal('COHANCE.NS', 'JASUB PROPERTY HOLDINGS LLP', 'SELL', 94_000_000),
  ] }));
  await page.goto('/deals');
  await expect(page.getByText(/Bought ₹34.9 Cr/)).toBeVisible();
  await page.getByLabel('Search deals').fill('motilal');
  await expect(page.getByText('COHANCE Ltd')).toHaveCount(0);
  await expect(page.getByText('CPPLUS Ltd')).toBeVisible();
  await page.getByLabel('Search deals').fill('');
  await page.getByRole('button', { name: 'Sells', exact: true }).click();
  await expect(page.getByText('CPPLUS Ltd')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '1 deal', exact: true })).toBeVisible();
});

test('tax calculators match hand-worked FY 2025-26 figures', async ({ page }) => {
  await signedIn(page);
  await page.goto('/calculators');
  await page.getByRole('button', { name: 'Income tax' }).click();
  // ₹15L salary: new regime 93,750 + cess; old regime (₹2L deductions) 1,87,500 + cess
  await expect(page.getByText('New regime, saves ₹97,500')).toBeVisible();
  await expect(page.getByText('₹1,95,000')).toBeVisible();
  await page.getByLabel('Old-regime deductions: 80C, 80D, HRA, home loan (₹)').fill('0');
  await page.getByLabel('Salary for the year (₹)').fill('1275000');  // taxable ₹12L: 87A rebate, no tax
  await expect(page.getByText('New regime, saves ₹1,87,200')).toBeVisible();
  await page.getByLabel('Salary for the year (₹)').fill('1285000');  // ₹10,000 over: marginal relief caps tax at 10,000
  await expect(page.getByText('₹10,400', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Capital gains' }).click();
  await expect(page.getByText('₹22,750', { exact: true })).toBeVisible();  // (3L - 1.25L) x 12.5% + cess
  await page.getByLabel('Months held').fill('6');
  await expect(page.getByText('₹62,400', { exact: true })).toBeVisible();  // 3L x 20% + cess

  await page.getByRole('button', { name: 'HRA exemption' }).click();
  await expect(page.getByText('₹1,80,000', { exact: true })).toBeVisible();  // rent - 10% of basic is lowest
  await page.getByLabel(/Metro city/).fill('2');
  await expect(page.getByText('Enter valid values')).toBeVisible();

  await page.getByRole('button', { name: 'EPF' }).click();
  await expect(page.getByText('EPF balance', { exact: true })).toBeVisible();
});

test('indices open their constituents and ETFs filter by category', async ({ page }) => {
  await signedIn(page);
  const index = (name: string, category: string) => ({
    name, category, last: 25240.6, change_pct: -0.06, pe: 20.59, pb: 3.1, dividend_yield: 1.35, year_high: 26373.2,
    year_low: 22179.9, return_30d: 12.87, return_1y: -2.45, advances: 20, declines: 30,
  });
  await page.route('**/api/v1/market/indices', route => route.fulfill({ json: [
    index('NIFTY 50', 'Broad Market Indices'), index('NIFTY BANK', 'Sectoral Indices'),
  ] }));
  await page.route('**/api/v1/market/indices/NIFTY%2050', route => route.fulfill({ json: { index: null, members: [
    { ticker: 'TCS.NS', name: 'Tata Consultancy', sector: 'IT', price: 3100, change_pct: 3.33, pe: 24, market_cap: 1e13, return_1y_pct: -20 },
  ] } }));
  await page.route('**/api/v1/market/etfs', route => route.fulfill({ json: [
    { symbol: 'SILVERBEES', underlying: 'Domestic price of Silver', category: 'Silver', price: 171.78, change_pct: -2.86, nav: 176.66,
      premium_pct: -2.76, traded_value: 4.185e9, year_high: 360, year_low: 143.65, return_30d: -15.24, return_1y: 19.45 },
    { symbol: 'NIFTYBEES', underlying: 'Nifty 50 Index', category: 'Broad market', price: 280, change_pct: 0.1, nav: 280.4,
      premium_pct: -0.15, traded_value: 1.71e9, year_high: 300, year_low: 240, return_30d: 5, return_1y: -2 },
  ] }));
  await page.goto('/indices');
  await page.getByRole('button', { name: 'Sectoral Indices' }).click();
  await expect(page.getByRole('button', { name: 'NIFTY 50', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'All', exact: true }).click();
  await page.getByRole('button', { name: 'NIFTY 50', exact: true }).click();
  await expect(page.getByRole('link', { name: 'TCS', exact: true })).toBeVisible();
  await expect(page.getByText('1 stock, largest first')).toBeVisible();

  await page.getByRole('tab', { name: 'ETFs' }).click();
  await expect(page.getByText('₹419 Cr')).toBeVisible();
  await expect(page.getByText('-2.76%')).toBeVisible();
  await page.getByRole('button', { name: /^Broad market/ }).click();
  await expect(page.getByText('SILVERBEES')).toHaveCount(0);
  await expect(page.getByText('NIFTYBEES')).toBeVisible();

  // Jargon in a column header explains itself in plain words, by tap as well as hover
  await page.getByRole('columnheader', { name: 'ETF' }).getByRole('button', { name: 'ETF' }).click();
  await expect(page.getByRole('dialog')).toContainText('a basket of stocks, bonds or gold');
});

test('technical presets send their filters and the table shows RSI and traded value', async ({ page }) => {
  await signedIn(page);
  const seen: URLSearchParams[] = [];
  await page.route('**/api/v1/stocks/search**', route => {
    seen.push(new URL(route.request().url()).searchParams);
    return route.fulfill({ json: { total_count: 1, stocks: [{
      ticker: 'HOT.NS', name: 'Hot Ltd', price: '₹100.00', cap: '₹1,000 Cr', risk: 50, signal: 'Neutral', status: 'up',
      pe: 20, beta: 1, rsi_14: 76.4, from_high_52w_pct: -1.2, turnover_1d: 9.5e9, tracked: true, strength: 87,
    }] } });
  });
  await page.goto('/explorer');
  await page.getByRole('button', { name: 'Most traded', exact: true }).click();
  await expect.poll(() => seen.some(p => p.get('turnover_min_cr') === '100' && p.get('sort') === '-turnover')).toBe(true);
  const row = page.getByRole('row', { name: /HOT\.NS/ });
  await expect(row).toContainText('76');
  await expect(row).toContainText('-1.2%');
  await expect(row).toContainText('₹950 Cr');
  await expect(row.getByRole('cell').nth(await page.getByRole('columnheader').filter({ hasText: 'Strength' }).evaluate(th => th.cellIndex))).toHaveText('87');
});

test('markets lists the most traded stocks', async ({ page }) => {
  await signedIn(page);
  await page.route('**/api/v1/market/overview', route => route.fulfill({ json: {
    indices: null, sector_indices: null, breadth: null, flows: null, gainers: [], losers: [], sectors: [],
    most_traded: [{ ticker: 'HDFCBANK.NS', name: 'HDFC Bank', price: 980, change_pct: 0.5, turnover: 2.1e10 }],
  } }));
  await page.route('**/api/v1/market/themes', route => route.fulfill({ json: [] }));
  await page.goto('/markets');
  await expect(page.getByText('Most traded')).toBeVisible();
  await expect(page.getByText('₹2,100 Cr')).toBeVisible();
});

test('a chat answer charts the stocks it looked up, without showing the stream marker', async ({ page }) => {
  await signedIn(page);
  await page.route('**/api/v1/chat/stream', route => route.fulfill({
    body: 'TCS looks **fairly priced**.\x1e{"tickers": ["TCS.NS"]}', contentType: 'text/plain',
  }));
  await page.route('**/api/v1/stocks/TCS.NS/history**', route => route.fulfill({ json: {
    ticker: 'TCS.NS', range: '6M', change_pct: -8.4, points: [{ date: '2026-05-12', close: 3400 }, { date: '2026-11-12', close: 3114.4 }],
  } }));
  await page.goto('/calculators');
  await page.getByRole('button', { name: 'Open Kosh, the research assistant' }).click();
  await page.getByLabel('Message').fill('Is TCS a buy?');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('fairly priced')).toBeVisible();
  const chart = page.getByRole('figure', { name: 'TCS price, last 6 months' });
  await expect(chart).toContainText('-8.40% in 6 months');
  await expect(chart.getByRole('link', { name: 'TCS' })).toHaveAttribute('href', '/research/TCS.NS');
  await expect(page.getByText('"tickers"')).toHaveCount(0);
});

test('the gallery lists all my chats, private or shared, then other users\' shared ones', async ({ page }) => {
  await signedIn(page);
  let deleted = '';
  await page.route('**/api/v1/chat/shared/**', route => {
    deleted = route.request().method() === 'DELETE' ? route.request().url() : deleted;
    return route.fulfill({ status: 204 });
  });
  await page.route('**/api/v1/chat/gallery', route => route.fulfill({ json: [
    { token: 'mine1', mine: true, listed: false, question: 'Is TCS a buy?', tickers: ['TCS.NS'], messages: 2, created_at: '2026-11-12T10:00:00' },
    { token: 'mine2', mine: true, listed: true, question: 'How risky is ITC?', tickers: [], messages: 4, created_at: '2026-11-11T10:00:00' },
    { token: 'their1', mine: false, listed: true, question: 'Compare banks', tickers: [], messages: 2, created_at: '2026-11-10T10:00:00' },
  ] }));
  await page.goto('/gallery');
  const mine = page.getByRole('region', { name: 'Your chats' });
  await expect(mine.getByRole('link', { name: /^Is TCS a buy\?/ })).toHaveAttribute('href', '/shared/mine1');
  await expect(mine.getByRole('link', { name: /^Is TCS a buy\?/ })).toContainText('Private · TCS · 2 messages');
  await expect(mine.getByRole('link', { name: /^How risky is ITC\?/ })).toContainText('Shared · 4 messages');
  const theirs = page.getByRole('region', { name: 'Shared by other users' });
  await expect(theirs.getByRole('link', { name: /^Compare banks/ })).toBeVisible();
  await expect(theirs.getByRole('button')).toHaveCount(0);  // only your own chats can be deleted
  await mine.getByRole('button', { name: 'Delete chat: Is TCS a buy?' }).click();
  await expect.poll(() => deleted).toMatch(/\/chat\/shared\/mine1$/);
});

test('a saved chat continues from the gallery: mine in place, someone else\'s as my own copy', async ({ page }) => {
  await signedIn(page);
  const chats: Record<string, unknown> = {
    mine1: { token: 'mine1', mine: true, listed: false, created_at: '2026-11-12T10:00:00',
      messages: [{ role: 'user', content: 'Is TCS a buy?' }, { role: 'assistant', content: 'A Hold for now.' }] },
    their1: { token: 'their1', mine: false, listed: true, created_at: '2026-11-10T10:00:00',
      messages: [{ role: 'user', content: 'Compare banks' }, { role: 'assistant', content: 'HDFC is cheaper.' }] },
  };
  await page.route('**/api/v1/chat/gallery', route => route.fulfill({ json: [
    { token: 'mine1', mine: true, listed: false, question: 'Is TCS a buy?', tickers: [], messages: 2, created_at: '2026-11-12T10:00:00' },
    { token: 'their1', mine: false, listed: true, question: 'Compare banks', tickers: [], messages: 2, created_at: '2026-11-10T10:00:00' },
  ] }));
  await page.route('**/api/v1/chat/shared/*', route => route.fulfill({ json: chats[route.request().url().split('/').pop()!] }));
  let sent: { messages: { content: string }[] } | null = null;
  await page.route('**/api/v1/chat/stream', route => {
    sent = route.request().postDataJSON();
    return route.fulfill({ body: 'Still a Hold.', contentType: 'text/plain' });
  });
  const saves: { method: string; url: string }[] = [];
  await page.route('**/api/v1/chat/saved**', route => {
    saves.push({ method: route.request().method(), url: route.request().url() });
    return route.fulfill({ json: { token: 'new1' } });
  });

  await page.goto('/gallery');
  await page.getByRole('link', { name: 'Continue chat: Is TCS a buy?' }).click();
  await expect(page.getByText('A Hold for now.').last()).toBeVisible();
  await page.getByLabel('Message').fill('And now?');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('Still a Hold.')).toBeVisible();
  expect(sent!.messages.map(m => m.content)).toEqual(['Is TCS a buy?', 'A Hold for now.', 'And now?']);  // the model sees the earlier turns
  await expect.poll(() => saves.length).toBe(1);
  expect(saves[0]).toMatchObject({ method: 'PUT', url: expect.stringMatching(/\/chat\/saved\/mine1$/) });  // same chat, not a copy

  await page.goto('/shared/their1');
  await page.getByRole('button', { name: 'Continue in your own chat' }).click();
  await page.getByLabel('Message').fill('And ICICI?');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => saves.length).toBe(2);
  expect(saves[1].method).toBe('POST');  // their chat stays theirs: mine is a new one
});

test('Find stocks opens on Indian stocks, largest first', async ({ page }) => {
  await signedIn(page);
  const seen: URLSearchParams[] = [];
  await page.route('**/api/v1/stocks/search**', route => {
    seen.push(new URL(route.request().url()).searchParams);
    return route.fulfill({ json: { stocks: [], total_count: 0 } });
  });
  await page.goto('/explorer');
  await expect.poll(() => seen.some(p => p.get('market') === 'india' && p.get('sort') === '-market_cap')).toBe(true);
  await expect(page.getByRole('heading', { name: 'Find stocks', level: 1 })).toBeAttached();
});

test('signals read in words and filter by type and by what I own', async ({ page }) => {
  await signedIn(page);
  await page.route('**/api/v1/portfolio/', route => route.fulfill({ json: { portfolios: [], total_count: 0 } }));
  await page.route('**/api/v1/signals**', route => route.fulfill({ json: { total_count: 2, signals: [
    { id: 1, ticker: 'TCS.NS', signal_type: 'large_deal', strength: 40, confidence: 0.7, timestamp: '2026-11-19T00:00:00Z',
      metadata: { direction: 'bullish', net_pct_of_company: 0.44 } },
    { id: 2, ticker: 'OTHER.NS', signal_type: 'promoter_pledge', strength: 60, confidence: 0.7, timestamp: '2026-11-18T00:00:00Z',
      metadata: { direction: 'bearish', pledged_pct_of_promoter: 40.68 } },
  ] } }));
  await page.goto('/signals');
  const list = page.getByRole('region', { name: /signal/ });
  await expect(list.getByRole('row', { name: /TCS/ })).toContainText('Bulk/block deals: net buying of 0.44% of the company');
  await expect(list.getByRole('row', { name: /TCS/ })).toContainText('Positive');
  await expect(list.getByRole('row', { name: /OTHER/ })).toContainText('Promoters have pledged 40.7% of their shares');
  await expect(page.getByRole('button', { name: 'US insider buying' })).toHaveCount(0);  // no chip without data

  await page.getByRole('button', { name: 'Promoter pledges' }).click();
  await expect(list.getByRole('row', { name: /TCS/ })).toHaveCount(0);

  await page.getByRole('button', { name: 'All', exact: true }).click();
  await page.getByLabel('Only stocks I hold or watch').check();  // TCS.NS is on the watchlist
  await expect(list.getByRole('row', { name: /TCS/ })).toContainText('(yours)');
  await expect(list.getByRole('row', { name: /OTHER/ })).toHaveCount(0);
});

test('a stock page explains its key numbers in words', async ({ page }) => {
  await signedIn(page);
  await page.route('**/api/v1/stocks/search**', route => route.fulfill({ json: { total_count: 1, stocks: [{
    ticker: 'TCS.NS', name: 'Tata Consultancy Services Limited', price: '₹2,376.20', cap: '₹8.61 L Cr', risk: 54, signal: 'Neutral',
    status: 'up', change_pct: 1.43, price_updated_at: null, sector: 'Technology', pe: 22.4, beta: 0.85, roe_pct: 45.6,
    debt_to_equity: 0.1, dividend_yield_pct: 2.1, return_1y_pct: -12.3,
  }] } }));
  await page.goto('/research/TCS.NS');
  await expect(page.getByRole('heading', { name: /Tata Consultancy Services Limited/, level: 1 })).toBeVisible();
  await expect(page.getByText('Market cap ₹8.61 L Cr')).toBeVisible();
  const numbers = page.getByRole('region', { name: 'Key numbers' });
  await expect(numbers).toContainText('Medium · 54/100');
  await expect(numbers).toContainText('Price for each rupee of yearly profit');
  await expect(numbers).toContainText('Moves about 0.8× as much as the market');
  await expect(page.getByRole('link', { name: 'Full risk breakdown' })).toHaveAttribute('href', '/risk/TCS.NS');
});

test('the stock page shows the live price, refreshing while the market is open', async ({ page }) => {
  await signedIn(page);
  await page.route('**/api/v1/market/status', route => route.fulfill({ json: {
    vix: { value: 13, change_percent: 0, status: 'calm' }, alerts: [], us_market: null,
    india_market: { name: 'India', index_name: 'NIFTY 50', index_value: 24000, index_change: '+0.1%', vix: 13, status: 'OPEN',
      secondary_index_name: null, secondary_index_value: null, secondary_index_change: null },
  } }));
  let asked = 0;
  await page.route('**/api/v1/stocks/EXAMPLE.NS/quote', route => {
    asked += 1;
    return route.fulfill({ json: { ticker: 'EXAMPLE.NS', name: 'Example Foods', price: 1234.5 + asked, previous_close: 1200,
      change_pct: 3, as_of: '2030-01-02T04:15:00Z', live: true } });
  });

  await page.goto('/research/EXAMPLE.NS');
  await expect(page.getByLabel('Live price')).toBeVisible();
  await expect(page.getByText('price as of 09:45 IST')).toBeVisible();  // 04:15 UTC
  const first = asked;
  await expect(page.getByText(`₹1,${234 + first}.50`)).toBeVisible();
  await expect(page.getByText(`₹1,${235 + first}.50`)).toBeVisible({ timeout: 20_000 });  // asked again ~15 s later
});

test('without NSE, indices and ETFs hide the figures only NSE has', async ({ page }) => {
  await signedIn(page);
  const idx = (name: string, category: string, last: number) => ({ name, category, last, change_pct: 0.5, pe: null, pb: null,
    dividend_yield: null, year_high: last * 1.1, year_low: last * 0.8, return_30d: 1.2, return_1y: 8.4, advances: null, declines: null });
  await page.route('**/api/v1/market/indices', route => route.fulfill({ json: [idx('NIFTY 50', 'Broad Market Indices', 25000)] }));
  await page.route('**/api/v1/market/etfs', route => route.fulfill({ json: [
    { symbol: 'LOWRET', underlying: 'Nifty 50 Index', category: 'Broad market', price: 100, change_pct: 0.1, nav: 99, premium_pct: 1.01,
      traded_value: null, year_high: 110, year_low: 90, return_30d: 1, return_1y: 2 },
    { symbol: 'HIGHRET', underlying: 'Gold', category: 'Gold', price: 50, change_pct: 0.2, nav: 50, premium_pct: 0,
      traded_value: null, year_high: 55, year_low: 40, return_30d: 3, return_1y: 30 },
  ] }));
  await page.goto('/indices');
  const indices = page.getByRole('region', { name: 'Indices', exact: true });
  await expect(indices.getByRole('row', { name: /NIFTY 50/ })).toContainText('25,000');
  await expect(indices.getByRole('columnheader', { name: 'P/E' })).toHaveCount(0);  // NSE-only: hidden, not a row of dashes
  await expect(page.getByText("Valuation and breadth aren't available right now.")).toBeVisible();

  await page.getByRole('tab', { name: 'ETFs' }).click();
  const etfs = page.getByRole('region', { name: 'ETFs' });
  await expect(etfs.getByRole('columnheader', { name: 'Traded' })).toHaveCount(0);
  await expect(etfs.getByRole('row').nth(1)).toContainText('HIGHRET');  // best 1-year return first when there's no traded value
});

test('the IPOs page says when there is no IPO source', async ({ page }) => {
  await signedIn(page);
  await page.route('**/api/v1/market/events', route => route.fulfill({ json: {
    earnings: [{ ticker: 'EXLABS.NS', company: 'Example Labs', date: '2027-01-11', detail: 'Expected date (from Yahoo)' }],
    corporate_actions: [], ipos: null,
  } }));
  await page.goto('/ipos');
  await expect(page.getByText('Unavailable from NSE right now.')).toBeVisible();
});

test('IPOs from SEBI prospectuses link to the filing and offer no analysis', async ({ page }) => {
  await signedIn(page);
  await page.route('**/api/v1/market/events', route => route.fulfill({ json: {
    earnings: [], corporate_actions: [],
    ipos: [
      { symbol: null, company: 'Example Forgings Limited', status: 'Prospectus filed 02 Dec', start_date: null, end_date: null, listing_date: null,
        price: null, segment: 'Main board', subscribed_times: null, document_url: 'https://www.sebi.gov.in/filings/public-issues/x.html', analysable: false },
      { symbol: 'NEWCO', company: 'New Co Limited', status: 'New listing', start_date: null, end_date: null, listing_date: '2026-12-03',
        price: null, segment: 'EQ', subscribed_times: null, document_url: null, analysable: false },
    ],
  } }));
  await page.goto('/ipos');
  await expect(page.getByRole('link', { name: 'Example Forgings Limited' })).toHaveAttribute('href', /sebi\.gov\.in/);
  await expect(page.getByRole('row', { name: /New Co Limited/ })).toContainText('New listing');
  await page.getByRole('link', { name: 'New Co Limited' }).click();
  await expect(page.getByText("NSE hasn't published this issue's details yet")).toBeVisible();
});

test('the fund explorer searches, narrows by period and fund type and plan, and asks with the chosen sort', async ({ page }) => {
  await signedIn(page);
  const asked: URL[] = [];
  const row = (code: number, name: string, r3: number | null) => ({ scheme_code: code, name: `${name} - Direct Plan - Growth`, category: 'Equity Scheme - Mid Cap Fund',
    group: 'mid cap', plan: 'direct', nav: 112.5, nav_date: '2026-12-11', day_change_pct: 0.4, return_1y_pct: 8, return_3y_pct: r3, return_5y_pct: null, vs_peers_3y: r3 ? r3 - 15 : null });
  await page.route('**/api/v1/funds?**', route => {
    const url = new URL(route.request().url());
    asked.push(url);
    const funds = url.searchParams.get('q') === 'example' ? [row(1, 'Example Mid Cap Fund', 18.2)] : [row(1, 'Example Mid Cap Fund', 18.2), row(2, 'New Mid Cap Fund', null)];
    return route.fulfill({ json: { total: funds.length, funds, with_returns: 1, groups: [{ group: 'mid cap', count: 2 }, { group: 'liquid', count: 9 },
      { group: 'overnight', count: 3 }, { group: 'nifty 50 index', count: 4 }, { group: 'nifty next 50 index', count: 2 }] } });
  });
  await page.goto('/funds');
  await expect(page.getByRole('heading', { name: 'Mutual funds', level: 1 })).toBeVisible();
  const example = page.getByRole('row', { name: /Example Mid Cap Fund/ });
  await expect(example).toContainText('+18.20%');
  await expect(example).toContainText('+3.20%');  // vs peers
  await expect(page.getByText('1 have a track record so far')).toBeVisible();
  await page.getByLabel('Search funds').fill('example');
  await expect(page.getByRole('row', { name: /New Mid Cap Fund/ })).toHaveCount(0);
  await expect(example).toContainText('Mid cap');  // the type column uses the plain name
  await page.getByRole('button', { name: 'Over 5 years' }).click();
  await expect.poll(() => asked.at(-1)?.searchParams.get('group')).toBe('nifty 50 index|nifty next 50 index|mid cap');
  await page.getByRole('combobox', { name: 'Fund type' }).click();
  await expect(page.getByRole('option')).toHaveText(['All fund types', 'Index funds (6)', 'Mid cap (2)']);  // both indices are one type
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Under 1 year' }).click();
  await page.getByRole('combobox', { name: 'Fund type' }).click();
  await page.getByRole('option', { name: 'Liquid (9)' }).click();
  await expect(page.getByText('Very short loans (up to 91 days)')).toBeVisible();
  await page.getByRole('button', { name: 'Regular', exact: true }).click();
  // wait for the request after both clicks: the Liquid pick alone already asks with group=liquid
  await expect.poll(() => asked.at(-1)?.searchParams.get('plan')).toBe('regular');
  expect(asked.at(-1)?.searchParams.get('group')).toBe('liquid');
  expect(asked.at(-1)?.searchParams.get('sort')).toBe('return_3y');
});

test('goals beyond retirement: add one, see the monthly amount it needs, and retirement leaves out what it sets aside', async ({ page }) => {
  await signedIn(page);
  let goals: Record<string, unknown>[] = [
    { name: 'Car', target: 500000, by: '2099-01-01', inflation: 0, return_pct: 0, set_aside: 600000, monthly_now: 0 },
  ];
  const puts: { goals: Record<string, unknown>[] }[] = [];
  await page.route('**/api/v1/portfolio/goals', route => {
    if (route.request().method() === 'PUT') { const body = route.request().postDataJSON(); puts.push(body); goals = body.goals; }
    return route.fulfill({ json: { goals } });
  });
  await page.route('**/api/v1/portfolio/retirement-goal', route =>
    route.fulfill({ json: { goal: null, invested: 400000, set_aside: 600000 } }));
  await page.goto('/calculators');
  await page.getByRole('button', { name: 'Goals', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Your goals' });
  await expect(panel).toContainText('Car');
  await expect(panel).toContainText("What you've set aside (₹6,00,000) gets there on its own.");

  const inTwoYears = new Date(Date.now() + 730 * 86400000).toISOString().slice(0, 10);
  await panel.getByLabel('Goal', { exact: true }).fill('House down payment');
  await panel.getByLabel('Need it by').fill(inTwoYears);
  await panel.getByLabel('Costs today').fill('1200000');
  await panel.getByLabel('Price rise a year').fill('0');
  await panel.getByLabel('Return a year').fill('0');
  await panel.getByRole('button', { name: 'Add goal' }).click();
  await expect.poll(() => puts.length).toBe(1);
  expect(puts[0].goals).toHaveLength(2);
  expect(puts[0].goals[1]).toMatchObject({ name: 'House down payment', target: 1200000, by: inTwoYears, set_aside: 0, monthly_now: 0 });
  await expect(panel).toContainText('Behind');
  await expect(panel).toContainText('Investing ₹50,000 a month gets you there.');  // 12 lakh over 24 months at 0%

  await panel.getByRole('button', { name: 'Delete Car' }).click();
  await expect.poll(() => puts.length).toBe(2);
  expect(puts[1].goals.map(g => g.name)).toEqual(['House down payment']);

  await page.getByRole('button', { name: 'Retirement' }).click();
  await expect(page.getByRole('region', { name: 'Your progress' })).toContainText('leaving out ₹6,00,000 set aside for your other goals');
});

test('a goal by kind suggests where to keep the money and the best funds for the time left', async ({ page }) => {
  await signedIn(page);
  const inSixMonths = new Date(Date.now() + 182 * 86400000).toISOString().slice(0, 10);
  const inTenYears = new Date(Date.now() + 3653 * 86400000).toISOString().slice(0, 10);
  const goals = [
    { kind: 'emergency', name: 'Rainy day', target: 300000, by: inSixMonths, inflation: 0, return_pct: 6, set_aside: 0, monthly_now: 0 },
    { kind: 'child', name: 'College', target: 2000000, by: inTenYears, inflation: 6, return_pct: 12, set_aside: 0, monthly_now: 0 },
  ];
  await page.route('**/api/v1/portfolio/goals', route => route.fulfill({ json: { goals } }));
  await page.route('**/api/v1/portfolio/retirement-goal', route => route.fulfill({ json: { goal: null, invested: 0, set_aside: 0 } }));
  const asked: string[] = [];
  await page.route('**/api/v1/funds?*', route => {
    const group = new URL(route.request().url()).searchParams.get('group') ?? '';
    asked.push(group);
    return route.fulfill({ json: { total: 1, groups: [], with_returns: 1, funds: [
      { scheme_code: asked.length, name: `Example ${group} Fund - Direct Plan - Growth`, return_3y_pct: 7.25, return_1y_pct: 7 }] } });
  });
  await page.goto('/calculators?tab=goals');
  const panel = page.getByRole('region', { name: 'Your goals' });
  await expect(panel).toContainText('Rainy day');
  expect(asked).toEqual([]);  // funds load only when a goal is opened

  await panel.getByRole('button', { name: 'Where to invest for it' }).first().click();
  await expect(panel).toContainText('Example liquid Fund');
  await expect(panel).toContainText('7.3% a year, 3y');
  await expect(panel).toContainText('Savings account or sweep-in FD');
  expect(asked).toEqual(['liquid']);

  await panel.getByRole('button', { name: 'Where to invest for it' }).nth(1).click();
  await expect(panel).toContainText('Mostly shares');
  await expect(panel).toContainText('Example nifty 50 index Fund');
  await expect(panel).toContainText('Sukanya Samriddhi Yojana');
  await expect(panel.getByRole('link', { name: 'Compare all funds' }).first()).toHaveAttribute('href', '/funds');
});

test('a screener formula is sent on Apply and a mistake is explained', async ({ page }) => {
  await signedIn(page);
  await page.route('**/api/v1/stocks/formula-fields', route => route.fulfill({ json: { roe: 'return on equity %', pe: 'price / earnings' } }));
  const searches: URL[] = [];
  await page.route('**/api/v1/stocks/search**', route => {
    const url = new URL(route.request().url());
    searches.push(url);
    return url.searchParams.get('formula') === 'price > 5'
      ? route.fulfill({ status: 422, json: { detail: 'Unknown field "price". Try: pe, roe' } })
      : route.fulfill({ json: { stocks: [], total_count: 0 } });
  });
  await page.goto('/explorer');
  await page.getByRole('button', { name: /^Filters/ }).click();
  const filters = page.getByRole('dialog', { name: 'Filters' });
  await filters.getByText('Fields you can use').click();
  await filters.getByRole('button', { name: 'roe', exact: true }).click();
  const box = filters.getByRole('textbox', { name: 'Formula' });
  await page.keyboard.type(' > 15');  // the caret is left at the end of the box
  await filters.getByRole('button', { name: 'Apply' }).click();
  await expect.poll(() => searches.at(-1)?.searchParams.get('formula')).toBe('roe > 15');
  await box.fill('price > 5');
  await filters.getByRole('button', { name: 'Apply' }).click();
  await expect(filters.getByText('Unknown field "price". Try: pe, roe')).toBeVisible();
});

test('a screen described in words fills the formula and sort, and runs', async ({ page }) => {
  await signedIn(page);
  await page.route('**/api/v1/users/me', route => route.fulfill({ json: { id: '1', email: 'analyst@quantara.com', features: ['kosh'] } }));
  let asked: unknown = null;
  await page.route('**/api/v1/stocks/screen-from-text', route => {
    asked = route.request().postDataJSON();
    return route.fulfill({ json: { formula: 'roe > 15 and debt_to_equity < 0.5', sort: '-roe', explanation: 'ROE above 15% and debt under half of equity.' } });
  });
  const searches: URL[] = [];
  await page.route('**/api/v1/stocks/search**', route => {
    searches.push(new URL(route.request().url()));
    return route.fulfill({ json: { stocks: [], total_count: 0 } });
  });
  await page.goto('/explorer');
  await page.getByRole('button', { name: /^Filters/ }).click();
  const filters = page.getByRole('dialog', { name: 'Filters' });
  await filters.getByRole('textbox', { name: 'Describe a screen' }).fill('quality firms with low debt');
  await filters.getByRole('button', { name: 'Make' }).click();
  await expect(filters.getByText('ROE above 15% and debt under half of equity.')).toBeVisible();
  expect(asked).toEqual({ text: 'quality firms with low debt' });
  await expect(filters.getByRole('textbox', { name: 'Formula' })).toHaveValue('roe > 15 and debt_to_equity < 0.5');
  await expect.poll(() => { const p = searches.at(-1)?.searchParams; return p && `${p.get('formula')} ${p.get('sort')}`; })
    .toBe('roe > 15 and debt_to_equity < 0.5 -roe');
});

test('a ticker no exchange lists shows "no stock called" and leads to upcoming IPOs', async ({ page }) => {
  await signedIn(page);
  let asked: URLSearchParams | undefined;
  await page.route('**/api/v1/stocks/resolve**', route => {
    asked = new URL(route.request().url()).searchParams;
    return route.fulfill({ status: 404, json: { detail: 'No listed security' } });
  });
  await page.route('**/api/v1/market/events', route => route.fulfill({ json: {
    earnings: [], corporate_actions: [],
    ipos: [{ symbol: 'STEEL', company: 'Steel Co Limited', status: 'Upcoming', start_date: '2026-11-10', end_date: '2026-11-12', listing_date: null, price: 'Rs.78 to Rs.82', segment: 'EQ', subscribed_times: null }],
  } }));
  await page.goto('/research/EXAMPLEPRIVATE');
  const popup = page.getByRole('dialog', { name: 'No stock called EXAMPLEPRIVATE' });
  await expect(popup).toContainText('No exchange lists this ticker.');
  expect(asked?.get('exact')).toBe('true'); // a URL ticker never falls back to a company name
  await expect(page.getByRole('heading', { name: 'EXAMPLEPRIVATE', exact: true })).toHaveCount(0);
  await popup.getByRole('link', { name: 'Explore Upcoming IPOs' }).click();
  await expect(page).toHaveURL(/\/ipos$/);
  await expect(page.getByText('Steel Co Limited')).toBeVisible();
});
