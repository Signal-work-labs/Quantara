import { test, expect, type Page } from '@playwright/test';

async function signedIn(page: Page) {
  await page.addInitScript(() => localStorage.setItem('quantara_user', JSON.stringify({ id: '1', email: 'analyst@example.com' })));
  await page.route('**/api/v1/**', route => route.fulfill({ json: {} }));
  await page.route('**/api/v1/watchlist/**', route => route.fulfill({ json: route.request().url().includes('alerts') ? { alerts: [], unread_count: 0 } : { items: [] } }));
  await page.route('**/api/v1/auth/refresh', route => route.fulfill({ json: { access_token: 'tok' } }));
  await page.route('**/api/v1/alerts/reminders/**', route => route.fulfill({ json: [] }));
}

const filing = {
  company: 'Example Foods Limited', document_url: 'https://www.sebi.gov.in/filings/public-issues/dec-2026/example_106001.html',
  filed: 'Prospectus filed 19 Dec', pages: 480, listed: null,
  timeline: [
    { key: 'opens', label: 'Bidding opens', date: '2026-12-28', page: 1 },
    { key: 'listing', label: 'Listing', date: '2027-01-04', page: 406 },
  ],
  face_value: 10, exchanges: ['BSE', 'NSE'], sme: false, promoters: ['Asha Example'], lead_managers: ['Example Capital Advisors'],
  registrar: { name: 'MUFG Intime', allotment_url: 'https://in.mpms.mufg.com/Initial_Offer/public-issues.html' },
  amount_unit: '₹ in lakhs',
  offer: { fresh: { shares: '2,12,00,000', amount: null }, offer_for_sale: { shares: '52,00,000', amount: null }, total: { shares: '2,64,00,000', amount: null } },
  objects: [{ purpose: 'Repay borrowings', amount: '4,500.00' }],
  financials: { periods: ['Fiscal 2026', 'Fiscal 2025'], rows: [{ name: 'Revenue from operations', values: ['12,345.60', null] }] },
  kpis: [], peers: [{ name: 'Example Peer Limited', eps: '12.40', pe: '31.5', ronw: null, nav: null }],
  reservation: [{ category: 'QIB', share: 'Not more than 50% of the Net Offer' }],
  promoter_holding: { pre_offer_pct: '98.10', post_offer_pct: null },
  checks: [{ name: 'Fresh issue plus offer for sale equals the total offer', ok: true }, { name: 'Profit is below revenue in every year', ok: null }],
  sources: { eps: 210 },
  eps: { period: 'Fiscal 2026', basic: '2.50' },
  derived: [{ name: 'Revenue growth (%)', values: ['23.4', null] }],
  flags: [{ tone: 'warn', text: 'Part of the money goes to repaying loans rather than growing the business (₹4,500.00 lakh).', page: 98 },
          { tone: 'good', text: 'Revenue and profit rose every full year shown.', page: 75 }],
};

test('a prospectus-only IPO opens its own page with dates, offer, peers, lots and checks', async ({ page }) => {
  await signedIn(page);
  await page.route('**/api/v1/market/events', route => route.fulfill({ json: { earnings: [], corporate_actions: [], ipos: [
    { symbol: null, company: 'Example Foods Limited', status: 'Prospectus filed 19 Dec', start_date: null, end_date: null, listing_date: null,
      price: 'Rs.100 to Rs.105', segment: 'Main board', subscribed_times: null, document_url: filing.document_url, analysable: false, filing_id: '106001' }] } }));
  await page.route('**/api/v1/market/ipos/filings/106001', route => route.fulfill({ json: filing }));
  await page.goto('/ipos');
  // a filed prospectus sits in its own section with just the filing date
  await expect(page.getByRole('region', { name: 'Prospectus filed', exact: true }).getByRole('row', { name: /Example Foods Limited/ })).toContainText('19 Dec');
  await page.getByRole('link', { name: 'Example Foods Limited' }).click();
  await expect(page).toHaveURL(/\/ipos\/filing\/106001$/);
  await expect(page.getByRole('heading', { name: 'Example Foods Limited' })).toBeVisible();
  const timeline = page.getByRole('region', { name: 'Timeline' });
  await expect(timeline).toContainText('Bidding opens');
  await expect(timeline).toContainText('Prospectus p. 406');
  await expect(page.getByRole('region', { name: 'The offer' })).toContainText('2,12,00,000 shares');
  await expect(page.getByRole('region', { name: 'The offer' })).toContainText('98.10% before, —% after');
  await expect(page.getByRole('row', { name: /Example Peer Limited/ })).toContainText('31.5');
  await expect(page.getByRole('row', { name: /Example Peer Limited/ })).toContainText('₹12.40');
  await expect(page.getByRole('region', { name: 'What the money is for' })).toContainText('₹4,500.00 lakh');
  await expect(page.getByRole('row', { name: /Revenue from operations/ })).toContainText('₹12,345.60');
  await expect(page.getByRole('region', { name: 'Financials' }).first()).toContainText('in ₹ lakh');
  await expect(page.getByRole('link', { name: 'MUFG Intime (registrar)' })).toHaveAttribute('href', /mpms\.mufg\.com/);
  await expect(page.getByRole('region', { name: 'How this was checked' }).getByLabel('Passed')).toHaveCount(1);
  await expect(page.getByRole('region', { name: 'How this was checked' }).getByLabel('Not enough data to check')).toHaveCount(1);

  // ₹2 lakh retail cap at ₹105 x 140 shares = ₹14,700 a lot: 13 lots; small HNI 14 to 68 lots
  await page.getByLabel('Upper price').fill('105');
  await page.getByLabel('Shares per lot').fill('140');
  const lots = page.getByRole('region', { name: 'Lots by investor category' });
  await expect(lots.getByRole('row', { name: /Retail/ })).toContainText('1 to 13');
  await expect(lots.getByRole('row', { name: /Small HNI/ })).toContainText('14 to 68');
  await expect(lots.getByRole('row', { name: /Big HNI/ })).toContainText('69 or more');

  // The price band from the IPO list is filled in; P/E = 105 / 2.50 = 42.0 against the one peer's 31.5: 33% above
  const value = page.getByRole('region', { name: 'Valuation' });
  await expect(value).toContainText('P/E at ₹105');
  await expect(value).toContainText('42.0');
  await expect(value).toContainText('33% above');
  await expect(value).toContainText('Prospectus p. 210');
  const weigh = page.getByRole('region', { name: 'Worth weighing' });
  await expect(weigh.getByLabel('Caution')).toHaveCount(1);
  await expect(weigh).toContainText('repaying loans');
  await expect(weigh.getByLabel('In its favour')).toHaveCount(1);
  await expect(page.getByRole('region', { name: 'Growth and margins' }).getByRole('row', { name: /Revenue growth/ })).toContainText('23.4');
});

test('a loss-making company gets no P/E, and a new listing links to its prospectus', async ({ page }) => {
  await signedIn(page);
  await page.route('**/api/v1/market/events', route => route.fulfill({ json: { earnings: [], corporate_actions: [], ipos: [
    { symbol: 'EXFOODS', company: 'Example Foods Limited', status: 'New listing', start_date: null, end_date: null, listing_date: '2027-01-04',
      price: null, segment: 'EQ', subscribed_times: null, document_url: null, analysable: false, filing_id: '106001' }] } }));
  await page.route('**/api/v1/market/ipos/filings/106001', route => route.fulfill({ json: { ...filing, eps: { period: 'Fiscal 2026', basic: '(3.09)' } } }));
  await page.route('**/api/v1/market/ipos/EXFOODS/analysis**', route => route.fulfill({ status: 404, json: { detail: 'NSE has no IPO details' } }));
  await page.goto('/ipos/EXFOODS?series=EQ');
  await page.getByRole('link', { name: 'Checked facts from the prospectus' }).click();
  await expect(page).toHaveURL(/\/ipos\/filing\/106001$/);
  await expect(page.getByRole('region', { name: 'Valuation' })).toContainText("made a loss in Fiscal 2026 (basic EPS ₹(3.09)), so a P/E doesn't apply");
});

test('recent listings show the issue price, listing gain and return since', async ({ page }) => {
  await signedIn(page);
  await page.route('**/api/v1/market/events', route => route.fulfill({ json: { earnings: [], corporate_actions: [], ipos: [] } }));
  await page.route('**/api/v1/market/ipos/listed', route => route.fulfill({ json: [
    { symbol: 'NEWCO', company: 'New Co Limited', listing_date: '2026-12-24', issue_price: 425, listing_open: 509, listing_close: 503.8,
      listing_gain_pct: 19.76, price: 480, return_pct: 12.94 }] }));
  await page.goto('/ipos');
  const row = page.getByRole('row', { name: /New Co Limited/ });
  await expect(row).toContainText('₹425');
  await expect(row).toContainText('19.76%');
  await expect(row).toContainText('12.94%');
});

test('an IPO offers a reminder only before it opens', async ({ page }) => {
  await signedIn(page);
  const day = (n: number) => new Date(Date.now() + n * 86400e3).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  const ipo = (symbol: string, company: string, status: string, start: number) => ({ symbol, company, status, start_date: day(start), end_date: day(start + 2),
    listing_date: day(start + 5), price: 'Rs.100 to Rs.105', segment: 'EQ', subscribed_times: null, document_url: null, analysable: false, filing_id: null });
  await page.route('**/api/v1/market/events', route => route.fulfill({ json: { earnings: [], corporate_actions: [], ipos: [
    ipo('EXOPEN', 'Example Open Limited', 'Open', -1), ipo('EXSOON', 'Example Soon Limited', 'Upcoming', 3)] } }));
  await page.goto('/ipos');
  await expect(page.getByRole('row', { name: /Example Soon Limited/ }).getByRole('button', { name: 'Set reminder: Example Soon Limited IPO opens' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Open now', exact: true }).getByRole('row', { name: /Example Open Limited/ })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Upcoming', exact: true }).getByRole('row', { name: /Example Soon Limited/ })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Recently listed', exact: true })).toHaveCount(0);  // empty stages are hidden
  await expect(page.getByRole('row', { name: /Example Open Limited/ }).getByRole('button', { name: /reminder/i })).toHaveCount(0);
});

test('a listed IPO links to its stock page and shows how the listing went', async ({ page }) => {
  await signedIn(page);
  await page.route('**/api/v1/market/events', route => route.fulfill({ json: { earnings: [], corporate_actions: [], ipos: [
    { symbol: 'NEWCO', company: 'New Co Limited', status: 'Listed', start_date: '2026-12-15', end_date: '2026-12-17', listing_date: '2026-12-22',
      price: 'Rs.400 to Rs.425', segment: 'EQ', subscribed_times: 12.5, document_url: null, analysable: false, filing_id: null }] } }));
  await page.route('**/api/v1/market/ipos/listed', route => route.fulfill({ json: [
    { symbol: 'NEWCO', company: 'New Co Limited', listing_date: '2026-12-22', issue_price: 425, listing_open: 509, listing_close: 503.8,
      listing_gain_pct: 19.76, price: 480, return_pct: 12.94 }] }));
  await page.goto('/ipos');
  // it's in both Recently listed (its IPO page) and How recent listings did (its stock page)
  await page.getByRole('region', { name: 'Recently listed', exact: true }).getByRole('link', { name: 'New Co Limited' }).click();
  const trading = page.getByRole('region', { name: 'Now trading' });
  await expect(trading).toContainText('19.76%');
  await expect(trading.getByRole('link', { name: 'Open its stock page' })).toHaveAttribute('href', '/research/NEWCO.NS');
  await expect(page.getByRole('button', { name: /reminder/i })).toHaveCount(0);
});

test('an IPO page shows the issue, timeline, subscription, lots, anchors and company at once', async ({ page }) => {
  await signedIn(page);
  const day = (n: number) => new Date(Date.now() + n * 86400e3).toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
  await page.route('**/api/v1/market/events', route => route.fulfill({ json: { earnings: [], corporate_actions: [], ipos: [
    { symbol: 'STEEL', company: 'Steel Co Limited', status: 'Open', start_date: day(-2), end_date: day(0), listing_date: null,
      price: 'Rs.78 to Rs.82', segment: 'EQ', subscribed_times: 3.2, document_url: null, analysable: true, filing_id: null },
    { symbol: 'SMALLCO', company: 'Small Co Limited', status: 'Upcoming', start_date: day(5), end_date: day(7), listing_date: null,
      price: 'Rs.77 to Rs.81', segment: 'SME', subscribed_times: null, document_url: null, analysable: true, filing_id: null }] } }));
  await page.route('**/api/v1/market/ipos/STEEL/issue**', route => route.fulfill({ json: {
    lot_shares: 182, start_date: day(-2), end_date: day(0), price_range: 'Rs. 78 to Rs. 82 per Equity Share',
    timeline: [{ key: 'allotment', label: 'Allotment', date: day(1) }, { key: 'refunds', label: 'Refunds', date: day(2) },
               { key: 'demat', label: 'Shares in demat', date: day(2) }, { key: 'listing', label: 'Listing', date: day(3) }],
    subscription: { qib: 1.44, nii: 14.01, nii_big: 14.3, nii_small: 13.44, retail: 4.89, total: 5.89 },
    fresh_issue_crore: 300, offer_for_sale_crore: null, face_value: 'Rs. 5 per Equity Share', lead_managers: 'Example Capital Advisors',
    registrar: 'Example Registry Private Limited', registrar_contact: 'A Person, +91 22 0000 0000',
    anchor_report_url: 'https://nsearchives.nseindia.com/content/ipo/ANCHOR_STEEL.zip', rhp_url: 'https://nsearchives.nseindia.com/content/ipo/RHP_STEEL.zip' } }));
  await page.route('**/api/v1/market/ipos/STEEL/company**', route => route.fulfill({ json: {
    cin: 'U27100MH2010PLC123456', address: '12 Example Road, Mumbai - 400 069, Maharashtra, India', email: 'cs@example.com', phone: '+91 22 1234 5678',
    website: 'www.example.com', promoters: 'A PERSON AND B PERSON', about: 'We make steel tubes for builders.' } }));
  await page.route('**/api/v1/market/ipos/*/analysis**', route => route.fulfill({ status: 503, json: { detail: 'AI unavailable' } }));
  await page.goto('/ipos/STEEL?series=EQ');

  await expect(page.getByRole('region', { name: 'The issue' })).toContainText('182 shares (₹14,924)');
  await expect(page.getByRole('region', { name: 'The issue' })).toContainText('₹300 Cr new shares');
  const timeline = page.getByRole('region', { name: 'Timeline' });
  await expect(timeline.getByRole('listitem').filter({ hasText: 'Opens' })).toContainText('Done');
  await expect(timeline.getByRole('listitem').filter({ hasText: 'Closes' })).toContainText('Today');
  await expect(timeline.getByRole('listitem').filter({ hasText: 'Listing' })).toContainText('Expected');
  const subs = page.getByRole('region', { name: 'Subscription by category' });
  await expect(subs.getByRole('row', { name: /Big HNIs/ })).toContainText('14.3x');
  // NSE's lot and the top of the band fill the calculator: ₹2 lakh / ₹14,924 a lot = 13 retail lots
  const lots = page.getByRole('region', { name: 'Lots by investor category' });
  await expect(lots.getByRole('row', { name: /Retail/ })).toContainText('1 to 13');
  await expect(page.getByRole('link', { name: 'Anchor allocation report (NSE)' })).toHaveAttribute('href', /nsearchives\.nseindia\.com/);
  const company = page.getByRole('region', { name: 'About the company' });
  await expect(company).toContainText('We make steel tubes for builders.');
  await expect(company.getByRole('link', { name: 'www.example.com' })).toHaveAttribute('href', 'https://www.example.com');
  await expect(company).toContainText('A Person and B Person');
  await expect(company).toContainText('Example Registry Private Limited');
  await expect(page.getByText('AI unavailable')).toBeVisible();  // the facts don't wait on, or fail with, the analysis

  // SME: individuals apply for exactly two lots, HNIs from three
  await page.route('**/api/v1/market/ipos/SMALLCO/issue**', route => route.fulfill({ json: { lot_shares: 1600, price_range: 'Rs. 77 to Rs. 81', timeline: [], subscription: {} } }));
  await page.goto('/ipos/SMALLCO?series=SME');
  const smeLots = page.getByRole('region', { name: 'Lots by investor category' });
  await expect(smeLots.getByRole('row', { name: /Individual investors/ })).toContainText('2');
  await expect(smeLots.getByRole('row', { name: /Small HNI/ })).toContainText('3 to 7');
  await expect(page.getByRole('region', { name: 'Subscription by category' })).toHaveCount(0);  // nothing bid yet: a message, not a table
});
