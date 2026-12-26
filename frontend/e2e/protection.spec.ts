import { test, expect } from '@playwright/test';
import saved from './fixtures/protection.json' with { type: 'json' };

test('insurance cover starts from what Quantara knows, saves the household and shows the gaps', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('quantara_user', JSON.stringify({ id: '1', email: 'analyst@quantara.com' })));
  await page.route('**/api/v1/**', route => route.fulfill({ json: {} }));
  await page.route('**/api/v1/watchlist/**', route =>
    route.fulfill({ json: route.request().url().includes('alerts') ? { alerts: [], unread_count: 0 } : { items: [] } }));
  await page.route('**/api/v1/auth/refresh', route => route.fulfill({ json: { access_token: 'tok' } }));
  const suggested = { age: 38, monthly_expenses: 110000, liquid_savings: 300000 };
  let body: Record<string, unknown> | null = null;
  await page.route('**/api/v1/protection', route => {
    if (route.request().method() === 'PUT') {
      body = route.request().postDataJSON();
      return route.fulfill({ json: { ...saved, saved_on: '2026-12-03', suggested } });
    }
    return route.fulfill({ json: { profile: null, saved_on: null, suggested, strategy: null } });
  });

  await page.goto('/insurance');
  await expect(page.getByRole('link', { name: 'Insurance cover' })).toBeVisible();
  // Age, expenses and savings come from the retirement goal and portfolios
  await expect(page.getByLabel('Age', { exact: true })).toHaveValue('38');
  await expect(page.getByLabel('Household expenses')).toHaveValue('110000');
  await expect(page.getByLabel('Savings and investments')).toHaveValue('300000');

  await page.getByLabel('Your income').fill('2400000');
  await page.getByLabel('Married?').click();
  await page.getByRole('option', { name: 'Yes' }).click();
  await page.getByLabel("Partner's income").fill('1200000');
  await page.getByRole('button', { name: 'Add someone' }).click();
  await page.getByLabel('Relation').click();
  await page.getByRole('option', { name: 'Parent' }).click();
  await page.getByLabel('Age', { exact: true }).nth(1).fill('66');
  await expect(page.getByLabel("Your parents' health cover")).toBeVisible();  // asked only once a parent depends on you
  await page.getByLabel('Diabetes').check();
  await page.getByRole('button', { name: 'Work out my cover' }).click();

  await expect.poll(() => body).not.toBeNull();
  expect(body).toMatchObject({ age: 38, income: 2400000, marital_status: 'Married', spouse_income: 1200000,
    dependent_details: [{ relation: 'parent', age: 66 }], dependents: 1, health_conditions: ['diabetes'] });

  const score = page.getByRole('region', { name: 'Protection score' });
  await expect(score).toContainText('12/ 100 · High Risk');
  const table = page.getByRole('region', { name: 'Cover and gaps' });
  await expect(table.getByRole('row', { name: /Term life/ })).toContainText('₹1.72 Cr');
  await expect(table.getByRole('row', { name: /Parents' health/ })).toContainText('₹7.0L');
  await expect(table.getByRole('row', { name: /Critical illness/ })).toContainText('₹50.0L₹10.0L₹40.0L');
  const findings = page.getByRole('region', { name: 'What to do' });
  await expect(findings.getByRole('listitem').first()).toContainText('Life cover gap of ₹1.72 Cr');

  await score.getByRole('button', { name: 'Edit details' }).click();
  await expect(page.getByLabel('Your income')).toHaveValue('2400000');
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(score).toBeVisible();
});

test('the insurance tabs show plan options, insurers, the family plan, calculators and snapshots', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('quantara_user', JSON.stringify({ id: '1', email: 'analyst@quantara.com' })));
  await page.route('**/api/v1/**', route => route.fulfill({ json: {} }));
  await page.route('**/api/v1/watchlist/**', route =>
    route.fulfill({ json: route.request().url().includes('alerts') ? { alerts: [], unread_count: 0 } : { items: [] } }));
  await page.route('**/api/v1/auth/refresh', route => route.fulfill({ json: { access_token: 'tok' } }));
  await page.route('**/api/v1/protection', route => route.fulfill({ json: { profile: saved.profile, strategy: saved.strategy, saved_on: '2026-12-03', suggested: {} } }));
  await page.route('**/api/v1/protection/options', route => route.fulfill({ json: saved.options }));
  await page.route('**/api/v1/protection/family', route => route.fulfill({ json: saved.family }));
  let calc: Record<string, unknown> | null = null;
  await page.route('**/api/v1/protection/calculators/life', route => {
    calc = route.request().postDataJSON();
    return route.fulfill({ json: { recommended_cover: 25000000, capital_requirement: 25000000, coverage_gap: 15000000, income_replacement_window: 22, inflation_adjusted_target: 8600000 } });
  });
  const snaps: Record<string, unknown>[] = [];
  await page.route('**/api/v1/protection/snapshots**', route => {
    if (route.request().method() === 'POST') snaps.unshift({ id: 'a1', saved_on: '2026-12-03', score: 12, rating: 'High Risk', life_gap: 1, health_gap: 2, annual_premium: 3, ...route.request().postDataJSON() });
    return route.fulfill({ json: route.request().method() === 'POST' ? snaps[0] : snaps });
  });

  await page.goto('/insurance');
  const tabs = page.getByRole('tablist', { name: 'Insurance cover sections' });

  await tabs.getByRole('tab', { name: 'Plans' }).click();
  await expect(page).toHaveURL(/tab=plans/);
  const term = page.getByRole('region', { name: /Term Life/ });
  await expect(term.getByRole('listitem').filter({ hasText: 'Recommended' })).toContainText('Term + Accident & Waiver Riders');
  await term.getByRole('listitem').first().getByRole('button', { name: 'Details' }).click();
  await expect(term).toContainText('Suicide within 12 months');
  await term.getByRole('checkbox', { name: 'Compare' }).nth(0).check();
  await term.getByRole('checkbox', { name: 'Compare' }).nth(3).check();
  await expect(page.getByRole('region', { name: 'Compare' })).toContainText('Pure Level Term states its benefits and exclusions most plainly');

  await tabs.getByRole('tab', { name: 'Insurers' }).click();
  const life = page.getByRole('region', { name: 'Life insurers' });
  await expect(life.getByRole('listitem').first()).toContainText('HDFC Life');
  await expect(life).toContainText('your cover runs past ₹1 Cr');
  await expect(page.getByRole('region', { name: 'General insurers selling health' })).toContainText('New India Assurance · government');
  // Health insurers: rejections scored once, and the (i) spells out the scales the server used
  const health = page.getByRole('region', { name: 'Standalone health insurers' });
  await expect(health.getByRole('listitem').first()).toContainText('Niva Bupa');
  await page.getByRole('button', { name: 'About Standalone health insurers' }).click();
  const how = page.getByRole('dialog');
  await expect(how).toContainText('claims rejected, 41 of 100: none at 15.0%, full at 3.0% or less');
  await expect(how).toContainText("Claims paid isn't scored on its own");
  await page.keyboard.press('Escape');

  await tabs.getByRole('tab', { name: 'Family' }).click();
  await expect(page.getByRole('region', { name: 'To buy for the whole family' })).toContainText('₹1.5L a year');
  await expect(page.getByRole('region', { name: 'Policies' })).toContainText('for Parent 1, Parent 2, senior policy');

  await tabs.getByRole('tab', { name: 'Calculators' }).click();
  const lifeCalc = page.getByRole('region', { name: 'Life cover' });
  await expect(lifeCalc.getByLabel('Your income')).toHaveValue('2400000');  // started from the saved details
  await lifeCalc.getByRole('button', { name: 'Work it out' }).click();
  await expect(lifeCalc).toContainText('About ₹1.50 Cr more term cover would replace it.');
  expect(calc).toMatchObject({ income: 2400000, years: 22, spouse_income: 1200000 });

  await tabs.getByRole('tab', { name: 'History' }).click();
  await page.getByLabel('Snapshot name').fill('Before buying term');
  await page.getByRole('button', { name: 'Save snapshot' }).click();
  await expect(page.getByRole('region', { name: 'History' })).toContainText('Before buying term');
});

test('the AI fills the form from a description, writes the plan, explains a result and reads a policy', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('quantara_user', JSON.stringify({ id: '1', email: 'analyst@quantara.com' })));
  await page.route('**/api/v1/**', route => route.fulfill({ json: {} }));
  await page.route('**/api/v1/watchlist/**', route =>
    route.fulfill({ json: route.request().url().includes('alerts') ? { alerts: [], unread_count: 0 } : { items: [] } }));
  await page.route('**/api/v1/auth/refresh', route => route.fulfill({ json: { access_token: 'tok' } }));
  let profile: unknown = null;
  await page.route('**/api/v1/protection', route => route.fulfill({ json: profile
    ? { profile: saved.profile, strategy: saved.strategy, saved_on: '2026-12-03', suggested: {} }
    : { profile: null, strategy: null, saved_on: null, suggested: { age: 30, monthly_expenses: null, liquid_savings: null } } }));
  await page.route('**/api/v1/protection/ai/describe', route => route.fulfill({ json: {
    age: 34, income: 1800000, marital_status: 'Married', occupation: 'Software engineer', city_tier: 'Tier 2 (Emerging Metro)', spouse_income: 0,
    dependent_details: [{ relation: 'child', age: 3 }], home_loan: 4500000, employer_benefits: ['Group Health'], lifestyle_risks: [], health_conditions: [],
    monthly_expenses: null, notes: ['Monthly expenses not given'] } }));
  await page.route('**/api/v1/protection/ai/plan', route => route.fulfill({ json: {
    summary: 'Your family relies on one income and the life cover gap is the biggest risk.', watchouts: ['Employer health cover ends with the job.'],
    priorities: [{ title: 'Buy term cover', action: 'Add about ₹1.75 Cr of term cover.', rationale: 'It replaces your income.', urgency: 'high' }] } }));
  await page.route('**/api/v1/protection/calculators/life', route => route.fulfill({ json: { recommended_cover: 25000000, capital_requirement: 25000000, coverage_gap: 15000000, income_replacement_window: 22, inflation_adjusted_target: 8600000 } }));
  await page.route('**/api/v1/protection/ai/explain', route => route.fulfill({ json: { summary: 'Most of it is the years left to work.', drivers: [{ factor: 'Years to replace', effect: 'Each extra year adds cover.' }], what_ifs: [] } }));
  await page.route('**/api/v1/protection/ai/policy', route => route.fulfill({ json: { fit: { category: 'life', gap: 17210519, covers_pct: 58, remaining_gap: 7210519, summary: 'If this is new cover, it closes 58% of your ₹1.72 Cr life gap, leaving ₹72.1L.' },
    terms: { is_insurance_policy: true, policy_name: 'Example Term Plan', insurer: 'Example Life', policy_type: 'term_life', sum_assured: 10000000, annual_premium: 12000, policy_term_years: 30,
      plain_summary: 'Pays your nominee on death.', key_benefits: ['Lump sum on death'], exclusions: ['Suicide in the first year'], waiting_periods: [], sub_limits: [], red_flags: ['Non-disclosure of smoking voids claims'] } } }));

  await page.goto('/insurance');
  await page.getByLabel('Or describe your household').fill("I'm 34, earn 18L in Pune, married, wife doesn't work, son of 3, home loan 45L");
  await page.getByRole('button', { name: 'Fill the form' }).click();
  await expect(page.getByLabel('Your income')).toHaveValue('1800000');
  await expect(page.getByLabel('Occupation')).toHaveValue('Software engineer');
  await expect(page.getByLabel('Home loan left')).toHaveValue('4500000');
  await expect(page.getByLabel('Relation')).toHaveText('Child');
  await expect(page.getByLabel('Health cover from my employer')).toBeChecked();
  await expect(page.getByRole('status')).toContainText('Monthly expenses not given');
  await expect(page.getByLabel('Age', { exact: true }).first()).toHaveValue('34');

  profile = saved.profile;
  await page.reload();
  const written = page.getByRole('region', { name: 'Your plan, written out' });
  await written.getByRole('button', { name: 'Write my plan' }).click();
  await expect(written).toContainText('Buy term cover · high urgency');
  await expect(written).toContainText('Employer health cover ends with the job.');

  await page.getByRole('tab', { name: 'Calculators' }).click();
  const lifeCalc = page.getByRole('region', { name: 'Life cover' });
  await lifeCalc.getByRole('button', { name: 'Work it out' }).click();
  await lifeCalc.getByRole('button', { name: 'Explain this result' }).click();
  await expect(lifeCalc).toContainText('Years to replace: Each extra year adds cover.');

  await page.getByRole('tab', { name: 'Policy check' }).click();
  await page.getByLabel('Policy PDF').setInputFiles({ name: 'term.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7 example') });
  const check = page.getByRole('region', { name: 'Policy check' });
  await expect(check).toContainText('closes 58% of your ₹1.72 Cr life gap');
  await expect(check).toContainText('Non-disclosure of smoking voids claims');
  await expect(check).toContainText('₹1.00 Cr');
});
