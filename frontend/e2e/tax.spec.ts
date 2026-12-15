import { test, expect } from '@playwright/test';

test('a Zerodha tradebook becomes a harvesting plan', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('quantara_user', JSON.stringify({ id: '1', email: 'analyst@quantara.com' }));
  });
  await page.route('**/api/v1/**', route => route.fulfill({ json: {} }));
  await page.route('**/api/v1/watchlist/**', route =>
    route.fulfill({ json: route.request().url().includes('alerts') ? { alerts: [], unread_count: 0 } : { items: [] } })
  );
  await page.route('**/api/v1/auth/refresh', route => route.fulfill({ json: { access_token: 'tok' } }));
  let sent: unknown = null;
  await page.route('**/api/v1/tax/harvest', route => {
    sent = route.request().postDataJSON();
    return route.fulfill({ json: {
      financial_year: '2026-27', realized_short_term: 40000, realized_long_term: 0, tax_so_far: 8320, exemption_left: 125000,
      tax_free_harvest: [{ symbol: 'ITC.NS', bought: '2024-06-01', quantity: 1000, gain: 100000 }],
      tax_free_total: 100000, tax_free_future_saving: 13000,
      loss_harvest: [{ symbol: 'ZOMATO.NS', bought: '2026-08-01', quantity: 100, loss: -5000, long_term: false }],
      loss_harvest_saving: 1040, turning_long_term: [], lots: [], warnings: ['IRFC: sold 100 more shares than the files show being bought'], no_price: [],
    } });
  });

  await page.goto('/tax');
  // Console's columns, a summary line first, an intraday-style duplicate and a non-trade row
  const csv = [
    'Tradebook for ABC123',
    'symbol,isin,trade_date,exchange,segment,series,trade_type,auction,quantity,price,trade_id,order_id,order_execution_time',
    'ITC,INE154A01025,2024-06-01,NSE,EQ,EQ,buy,false,1000.000000,300.000000,1,1,2024-06-01T10:00:00',
    'ZOMATO,INE758T01015,01-08-2026,NSE,EQ,EQ,BUY,false,100,"300.00",2,2,',
    'M&M,INE101A01026,15-Mar-2025,NSE,EQ,EQ,sell,false,5,2800,3,3,',
    'SOMETHING ODD,,2026-01-01,NSE,EQ,EQ,buy,false,1,1,4,4,',
  ].join('\n');
  await page.getByLabel('Tradebook CSV files').setInputFiles([{ name: 'tradebook.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) }]);

  await expect(page.getByText('This financial year (FY 2026-27) so far')).toBeVisible();
  expect(sent).toEqual({ trades: [
    { symbol: 'ITC', date: '2024-06-01', side: 'buy', quantity: 1000, price: 300 },
    { symbol: 'ZOMATO', date: '2026-08-01', side: 'buy', quantity: 100, price: 300 },
    { symbol: 'M&M', date: '2025-03-15', side: 'sell', quantity: 5, price: 2800 },
  ] });
  await expect(page.getByText(/realise ₹1,00,000 of long-term/)).toBeVisible();
  await expect(page.getByText(/cut this year's tax by ₹1,040/)).toBeVisible();
  await expect(page.getByRole('note')).toContainText('IRFC: sold 100 more shares');
  await expect(page.getByText('1 row skipped')).toBeVisible();
});

test('a tradebook saved as .xlsx is read too, date cells included', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('quantara_user', JSON.stringify({ id: '1', email: 'analyst@quantara.com' }));
  });
  await page.route('**/api/v1/**', route => route.fulfill({ json: {} }));
  await page.route('**/api/v1/watchlist/**', route =>
    route.fulfill({ json: route.request().url().includes('alerts') ? { alerts: [], unread_count: 0 } : { items: [] } })
  );
  await page.route('**/api/v1/auth/refresh', route => route.fulfill({ json: { access_token: 'tok' } }));
  let sent: unknown = null;
  await page.route('**/api/v1/tax/harvest', route => {
    sent = route.request().postDataJSON();
    return route.fulfill({ json: {} });
  });

  await page.goto('/tax');
  // e2e/fixtures/tradebook.xlsx: a title row, then Console's columns; ITC's date is a real Excel date cell
  await page.getByLabel('Tradebook CSV files').setInputFiles(new URL('./fixtures/tradebook.xlsx', import.meta.url).pathname);
  await expect.poll(() => sent).toEqual({ trades: [
    { symbol: 'ITC', date: '2024-06-01', side: 'buy', quantity: 1000, price: 300.5 },
    { symbol: 'M&M', date: '2025-03-15', side: 'sell', quantity: 5, price: 2800 },
  ] });
});

test('a Groww P&L report becomes buys and sells, one lot per row', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('quantara_user', JSON.stringify({ id: '1', email: 'analyst@quantara.com' }));
  });
  await page.route('**/api/v1/**', route => route.fulfill({ json: {} }));
  await page.route('**/api/v1/watchlist/**', route =>
    route.fulfill({ json: route.request().url().includes('alerts') ? { alerts: [], unread_count: 0 } : { items: [] } })
  );
  await page.route('**/api/v1/auth/refresh', route => route.fulfill({ json: { access_token: 'tok' } }));
  let sent: unknown = null;
  await page.route('**/api/v1/tax/harvest', route => {
    sent = route.request().postDataJSON();
    return route.fulfill({ json: {} });
  });

  await page.goto('/tax');
  // Two tables, each under its own header: sold lots, then lots still held
  const csv = [
    'P&L Statement for stocks from 01-04-2026 TO 19-11-2026',
    'Realised P&L,1200.0',
    'Realised trades',
    'Stock name,ISIN,Quantity,Buy date,Buy price,Buy value,Sell date,Sell price,Sell value,Realised P&L,Remark',
    'TATA CONSULTANCY SERV LT,INE467B01029,3.0,12-01-2024,3500.0,10500.0,15-06-2026,3900.0,11700.0,1200.0,',
    'Unrealised trades',
    'Stock name,ISIN,Quantity,Buy date,Buy price,Buy value,Closing date,Closing price,Closing value,Unrealised P&L,Remark',
    'RELIANCE INDUSTRIES LTD,INE002A01018,8.0,05-05-2023,1200.0,9600.0,19-11-2026,1400.0,11200.0,1600.0,',
  ].join('\n');
  await page.getByLabel('Tradebook CSV files').setInputFiles([{ name: 'pnl.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) }]);
  await expect.poll(() => sent).toEqual({ trades: [
    { symbol: 'INE467B01029', date: '2024-01-12', side: 'buy', quantity: 3, price: 3500 },
    { symbol: 'INE467B01029', date: '2026-06-15', side: 'sell', quantity: 3, price: 3900 },
    { symbol: 'INE002A01018', date: '2023-05-05', side: 'buy', quantity: 8, price: 1200 },
  ] });
});

test('a detailed CAS gives mutual fund gains and their tax, per financial year', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('quantara_user', JSON.stringify({ id: '1', email: 'analyst@quantara.com' }));
  });
  await page.route('**/api/v1/**', route => route.fulfill({ json: {} }));
  await page.route('**/api/v1/auth/refresh', route => route.fulfill({ json: { access_token: 'tok' } }));
  await page.route('**/api/v1/tax/fund-gains', route => {
    return route.fulfill({ json: { errors: ['Example Gift Fund: gifted-in units'], rows: [
      { fy: '2025-26', fund: 'Example Flexi Cap Fund [1/1]', isin: 'INF000A01AA1', equity: true, short_term: 0, long_term: 50000 },
      { fy: '2026-27', fund: 'Example Flexi Cap Fund [1/1]', isin: 'INF000A01AA1', equity: true, short_term: 10000, long_term: 150000 },
      { fy: '2026-27', fund: 'Example Bond Fund [1/1]', isin: 'INF000A01BB2', equity: false, short_term: 1000, long_term: 0 },
    ] } });
  });
  await page.goto('/tax');
  const panel = page.getByRole('region', { name: 'Mutual fund gains' });
  await expect(panel.getByLabel('CAS statement PDF')).toBeDisabled();  // needs the password first
  await panel.getByLabel('CAS password').fill('ABCDE1234F');
  await panel.getByLabel('CAS statement PDF').setInputFiles({ name: 'cas.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7 example') });

  // latest year first: (10,000 x 20% + (1,50,000 - 1,25,000) x 12.5%) x 1.04 = 5,330; the bond fund's gain is at the slab rate
  await expect(panel).toContainText('Estimated tax (besides slab-rate gains)₹5,330');
  await expect(panel).toContainText('Tax-free long-term allowance left₹0');
  await expect(panel).toContainText('Other funds, short-term₹1,000');
  await expect(panel.getByRole('row', { name: /Example Bond Fund/ })).toContainText('Debt or other fund');
  await expect(panel).toContainText('Left out: Example Gift Fund: gifted-in units');
  await expect(panel.getByLabel('CAS password')).toHaveValue('');  // not kept once used

  await panel.getByRole('combobox', { name: 'Financial year' }).click();
  await page.getByRole('option', { name: 'FY 2025-26' }).click();
  await expect(panel).toContainText('Estimated tax₹0');
  await expect(panel).toContainText('Tax-free long-term allowance left₹75,000');
});
