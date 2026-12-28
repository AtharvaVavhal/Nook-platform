// Financial states on the production bundle with a synthetic API. Every amount asserted here is one the API sent:
// missing information must never read as ₹0, and setup counts must reach owners only.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Browser, Page } from 'puppeteer-core';
import {
  buildProduction,
  findChrome,
  launch,
  serve,
  VIEWPORTS,
  type Api,
} from '../helpers/browser';

const chrome = findChrome();
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const LAKE = id(1);
const HILL = id(2);
const RESIDENT = id(9);
const MONTH = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
}).format(new Date());

interface Scope {
  invoices: number;
  coverage: { eligible: number; completed: number; pending: number };
  invoiced: string;
  collected: string;
  monthUnpaid: string;
  outstanding: string;
  overdue: string;
  open: number;
}

const scope = (part: Partial<Scope>): Scope => ({
  invoices: 4,
  coverage: { eligible: 10, completed: 10, pending: 0 },
  invoiced: '40000.00',
  collected: '25000.00',
  monthUnpaid: '15000.00',
  // Higher than the month's figure: earlier months are still unpaid.
  outstanding: '61000.00',
  overdue: '46000.00',
  open: 6,
  ...part,
});
const UNBILLED = {
  invoices: 0,
  invoiced: '0.00',
  collected: '0.00',
  monthUnpaid: '0.00',
  outstanding: '0.00',
  overdue: '0.00',
  open: 0,
};
const PAID = { monthUnpaid: '0.00', outstanding: '0.00', overdue: '0.00', open: 0 };

let role = 'OWNER';
let org: Scope;
let lake: Scope;
let fail: RegExp | null;
let omit: string[];
let rent: string | null;
let residentBilled: boolean;
/** A manager's API sends no coverage. This sends it anyway, to prove the page does not rely on that. */
let leakCoverage: boolean;

beforeEach(() => {
  role = 'OWNER';
  org = scope({ outstanding: '130500.00', overdue: '53000.00' });
  lake = scope({});
  fail = null;
  omit = [];
  rent = '8000.00';
  residentBilled = true;
  leakCoverage = false;
});

const coverage = (s: Scope) => (role === 'OWNER' || leakCoverage ? s.coverage : null);
const without = <T extends object>(value: T): T => {
  const copy = { ...value } as Record<string, unknown>;
  for (const key of omit) delete copy[key];
  return copy as T;
};

const dashboard = (propertyId: string) => {
  const s = propertyId === LAKE ? lake : scope({ ...UNBILLED });
  return without({
    property: { id: propertyId, code: 'P', name: propertyId === LAKE ? 'Lakeview' : 'Hillside' },
    asOf: new Date().toISOString(),
    today: `${MONTH}-15`,
    month: MONTH,
    days: 30,
    windows: {
      upcoming: { from: `${MONTH}-15`, toExclusive: `${MONTH}-28` },
      recent: { from: `${MONTH}-01`, to: `${MONTH}-15` },
    },
    access: {
      tenants: false,
      upcomingCheckIns: false,
      recentAdmissions: false,
      bookings: false,
      finance: true,
      activity: false,
    },
    inventory: {
      rooms: 1,
      beds: 2,
      occupiedBeds: 1,
      availableBeds: 1,
      outOfServiceBeds: 0,
      occupancyPercent: 50,
      byFloor: [],
      anomalies: { occupiedOutOfService: 0, stayNeedsReview: 0 },
    },
    tenants: null,
    bookings: null,
    activity: null,
    setupCoverage: coverage(s),
    finance: without({
      invoiceCount: s.invoices,
      invoiced: s.invoiced,
      collected: s.collected,
      monthUnpaid: s.monthUnpaid,
      outstanding: s.outstanding,
      overdue: { count: 2, amount: s.overdue },
      pendingPayments: { count: 4, amount: '15000.00' },
      recentPayments: [],
      unattributed: null,
    }),
  });
};

const listed = (s: Scope) => ({
  totals: {
    outstandingAmount: s.outstanding,
    outstandingCount: s.open,
    overdueAmount: s.overdue,
    overdueCount: s.overdue === '0.00' ? 0 : 2,
  },
  items: [],
  total: 0,
  page: 1,
  limit: 20,
  totalPages: 0,
});

const month = (m: string, s: Scope, invoices: number) => ({
  month: m,
  invoiced: invoices ? s.invoiced : '0.00',
  collected: invoices ? s.collected : '0.00',
  waived: '0.00',
  outstanding: invoices ? s.monthUnpaid : '0.00',
  overdue: '0.00',
  invoiceCount: invoices,
  paymentCount: invoices ? 1 : 0,
});

const api: Api = ({ path }) => {
  const url = new URL(path, 'http://test');
  if (fail?.test(path)) return { status: 500, body: { message: 'Synthetic failure' } };
  if (url.pathname === '/auth/me')
    return {
      body: {
        data: {
          user: {
            id: 'u',
            displayName: 'Test User',
            organization: { id: 'o', name: 'Test Hostel' },
            role,
            passwordChangeRequired: false,
          },
        },
      },
    };
  if (url.pathname === '/properties')
    return {
      body: {
        data: [
          { id: LAKE, code: 'L', name: 'Lakeview', archivedAt: null },
          { id: HILL, code: 'H', name: 'Hillside', archivedAt: null },
        ],
      },
    };
  const dash = /^\/properties\/([^/]+)\/dashboard$/.exec(url.pathname);
  if (dash) return { body: { data: dashboard(dash[1]!) } };
  if (url.pathname === '/finance/reports/monthly')
    return {
      body: without({
        month: MONTH,
        months: [month('2000-01', org, 0), month(MONTH, org, org.invoices)],
        issuedInvoiceCount: org.invoices,
        setupCoverage: coverage(org),
      }),
    };
  if (url.pathname === '/finance/outstanding' && url.searchParams.has('residentId'))
    return { body: listed(residentBilled ? lake : scope({ ...UNBILLED })) };
  if (url.pathname === '/finance/outstanding')
    return { body: listed(url.searchParams.get('propertyId') === LAKE ? lake : org) };
  if (url.pathname === '/deposits')
    return {
      body: {
        totals: Object.fromEntries(
          [
            'requiredAmount',
            'collectedAmount',
            'outstandingCollection',
            'heldBalance',
            'deductedAmount',
            'refundedAmount',
            'pendingRefunds',
          ].map((key) => [key, '0.00']),
        ),
        movements: {},
        items: [],
        total: 0,
        page: 1,
        limit: 20,
        totalPages: 0,
      },
    };
  if (url.pathname === `/residents/${RESIDENT}/stay-summary`)
    return {
      body: {
        resident: {
          id: RESIDENT,
          firstName: 'Test',
          lastName: 'Resident',
          phone: null,
          email: null,
          status: 'ACTIVE',
        },
        currentStayStatus: 'ACTIVE',
        currentStay: {
          booking: {
            id: id(20),
            bedId: id(21),
            bedLabel: 'B1',
            roomLabel: '101',
            propertyName: 'Lakeview',
            startDate: '2000-01-01T00:00:00.000Z',
            endDate: null,
            monthlyPrice: rent,
            upcomingRent: null,
            status: 'CONFIRMED',
            paymentStatus: 'PENDING',
            extensions: [],
          },
          admission: null,
          activeCheckIn: { id: id(22), bedId: id(21), checkInAt: '2000-01-01T00:00:00.000Z' },
        },
        upcomingBookings: [],
        lastCheckOut: null,
        financeBalance: listed(residentBilled ? lake : scope({ ...UNBILLED })),
      },
    };
  if (url.pathname === '/finance/invoices')
    return { body: { items: [], total: 0, page: 1, limit: 100, totalPages: 0 } };
  return undefined;
};

let browser: Browser;
let server: Awaited<ReturnType<typeof serve>>;

before(async () => {
  if (!chrome) return;
  server = await serve(buildProduction(), api);
  browser = await launch(chrome);
});
after(async () => {
  await browser?.close();
  await server?.close();
});

async function open(hash: string, viewport: (typeof VIEWPORTS)[number] = VIEWPORTS[0]) {
  server.calls.length = 0;
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.setViewport({ width: viewport.width, height: viewport.height });
  await page.goto(server.url + hash, { waitUntil: 'networkidle0' });
  return { page, errors };
}

const main = (page: Page) => page.$eval('#main', (el) => (el as HTMLElement).innerText);
const money = (page: Page) =>
  page.$eval(
    '#dash-finance',
    (el) => (el.closest('section') ?? el.parentElement!).textContent ?? '',
  );
/** The figure under a stat label. */
const stat = (page: Page, label: string) =>
  page.$$eval(
    '.fin-stat',
    (all, wanted) =>
      all
        .find((el) => el.querySelector('.card-label')?.textContent?.startsWith(wanted))
        ?.querySelector('strong')?.textContent ?? null,
    label,
  );
const noRupees = (text: string) => assert.doesNotMatch(text, /₹/);
const noSetupWords = (text: string) =>
  assert.doesNotMatch(text, /financial setup|set up|Partial|coverage/i);

const browserTest = (name: string, run: () => Promise<void>) => test(name, { skip: !chrome }, run);

for (const viewport of VIEWPORTS) {
  browserTest(`${viewport.name}: partial setup is labelled on every money screen`, async () => {
    org.coverage = lake.coverage = { eligible: 10, completed: 6, pending: 4 };
    for (const hash of [
      `#overview/${LAKE}`,
      '#finance',
      '#finance/outstanding',
      '#finance/reports',
      '#finance/deposits',
    ]) {
      const { page, errors } = await open(hash, viewport);
      assert.match(await main(page), /Partial figures\. 6 of 10 residents are set up\./, hash);
      assert.ok(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        ),
        `${hash} scrolls sideways`,
      );
      assert.deepEqual(errors, []);
      await page.close();
    }
  });
}

browserTest('no financial setup: a label and no amount anywhere', async () => {
  const none = { ...UNBILLED, coverage: { eligible: 10, completed: 0, pending: 10 } };
  org = scope(none);
  lake = scope(none);
  for (const hash of [`#overview/${LAKE}`, '#finance', '#finance/outstanding']) {
    const { page } = await open(hash);
    const text = hash.startsWith('#overview') ? await money(page) : await main(page);
    assert.match(text, /Financial setup pending/, hash);
    assert.doesNotMatch(text, /Fully paid|paid up/i, hash);
    noRupees(text);
    await page.close();
  }
  const reports = await open('#finance/reports');
  assert.match(await main(reports.page), /Financial setup pending/);
  noRupees(await main(reports.page));
  await reports.page.close();
});

browserTest('set up but never billed: no invoices, never fully paid', async () => {
  org = scope({ ...UNBILLED });
  lake = scope({ ...UNBILLED });
  for (const hash of [`#overview/${LAKE}`, '#finance', '#finance/outstanding']) {
    const { page } = await open(hash);
    const text = hash.startsWith('#overview') ? await money(page) : await main(page);
    assert.match(text, /No invoices issued/, hash);
    assert.doesNotMatch(text, /Fully paid|paid up/i, hash);
    noRupees(text);
    await page.close();
  }
});

browserTest('everything paid: zero is shown, and said to be paid', async () => {
  org = scope(PAID);
  lake = scope(PAID);
  for (const hash of [`#overview/${LAKE}`, '#finance', '#finance/outstanding']) {
    const { page } = await open(hash);
    assert.match(await main(page), /Fully paid/, hash);
    assert.equal(await stat(page, 'Outstanding (all months)'), '₹0.00', hash);
    await page.close();
  }
});

browserTest('month unpaid and all-time outstanding are separate figures', async () => {
  const overview = await open('#finance');
  assert.equal(await stat(overview.page, 'Month unpaid'), '₹15,000.00');
  assert.equal(await stat(overview.page, 'Outstanding (all months)'), '₹1,30,500.00');
  assert.equal(await stat(overview.page, 'Overdue (all months)'), '₹53,000.00');
  assert.match(await main(overview.page), /Overdue/);
  await overview.page.close();

  const panel = await open(`#overview/${LAKE}`);
  assert.equal(await stat(panel.page, 'Month unpaid'), '₹15,000.00');
  assert.equal(await stat(panel.page, 'Outstanding (all months)'), '₹61,000.00');
  assert.equal(await stat(panel.page, 'Not yet due'), '₹15,000.00');
  await panel.page.close();
});

browserTest('the dashboard drill-down stays on its property', async () => {
  const { page } = await open(`#overview/${LAKE}`);
  await page.locator('::-p-text(View outstanding invoices for Lakeview)').click();
  await page.waitForFunction(() => document.body.innerText.includes('Lakeview only'));
  await page.waitForNetworkIdle();
  assert.equal(await stat(page, 'Outstanding (all months)'), '₹61,000.00');
  assert.ok(
    server.calls.some(
      (c) => c.path.startsWith('/finance/outstanding?') && c.path.includes(`propertyId=${LAKE}`),
    ),
  );
  await page.locator('::-p-text(Show all properties)').click();
  await page.waitForFunction(() => document.body.innerText.includes('₹1,30,500.00'));
  assert.match(await main(page), /All properties/);
  await page.close();
});

browserTest('each property has its own state', async () => {
  const { page } = await open(`#overview/${HILL}`);
  const text = await money(page);
  assert.match(text, /No invoices issued/);
  noRupees(text);
  await page.close();
});

browserTest('a manager sees figures and no setup status, even if the API sent it', async () => {
  role = 'PROPERTY_MANAGER';
  leakCoverage = true;
  org.coverage = lake.coverage = { eligible: 10, completed: 6, pending: 4 };
  for (const hash of [
    `#overview/${LAKE}`,
    '#finance',
    '#finance/outstanding',
    '#finance/reports',
  ]) {
    const { page } = await open(hash);
    noSetupWords(await main(page).then((t) => t.replace(/^Setup$/m, '')));
    await page.close();
  }
  org = scope({ ...UNBILLED, coverage: { eligible: 10, completed: 0, pending: 10 } });
  const { page } = await open('#finance');
  assert.match(await main(page), /No invoices issued/);
  noSetupWords(await main(page).then((t) => t.replace(/^Setup$/m, '')));
  await page.close();
});

browserTest('a failed request shows unavailable and a retry, never zero', async () => {
  for (const [hash, broken] of [
    ['#finance', /reports\/monthly/],
    ['#finance', /finance\/outstanding/],
    ['#finance/outstanding', /finance\/outstanding/],
    ['#finance/reports', /reports\/monthly/],
    [`#overview/${LAKE}`, /dashboard/],
  ] as const) {
    fail = broken;
    const { page } = await open(hash);
    const text = await main(page);
    assert.match(text, /unavailable|went wrong|Synthetic failure/i, `${hash}: ${text}`);
    assert.match(text, /Try again/, hash);
    noRupees(text);
    await page.close();
  }
});

browserTest('when the scope of a zero cannot be checked, it is not shown as paid', async () => {
  org = scope(PAID);
  fail = /reports\/monthly/;
  const { page } = await open('#finance/outstanding');
  const text = await main(page);
  assert.match(text, /could not be confirmed/);
  assert.doesNotMatch(text, /Fully paid|paid up|₹/i);
  await page.close();
});

browserTest('a response without the invoice count is unavailable, not zero', async () => {
  omit = ['invoiceCount', 'issuedInvoiceCount'];
  org = scope(PAID);
  lake = scope(PAID);
  for (const hash of [`#overview/${LAKE}`, '#finance']) {
    const { page } = await open(hash);
    const text = hash === '#finance' ? await main(page) : await money(page);
    assert.match(text, /Finance figures are unavailable/, hash);
    noRupees(text);
    await page.close();
  }
});

browserTest('no deposit accounts: no row of zero totals', async () => {
  const { page } = await open('#finance/deposits');
  const text = await main(page);
  assert.match(text, /No deposits are recorded yet/);
  noRupees(text);
  await page.close();
});

async function residentFinance() {
  const { page, errors } = await open(`#residents/${RESIDENT}/profile`);
  await page.waitForSelector('.profile-tab');
  await page.$$eval('.profile-tab', (tabs) =>
    (tabs.find((el) => el.textContent?.includes('Financial')) as HTMLElement).click(),
  );
  await page.waitForNetworkIdle();
  return { page, errors };
}

browserTest('resident tab: nothing billed shows the reason to an owner only', async () => {
  residentBilled = false;
  rent = null;
  for (const [as, wanted] of [
    ['OWNER', /Financial setup pending/],
    ['PROPERTY_MANAGER', /No invoices issued/],
  ] as const) {
    role = as;
    const { page, errors } = await residentFinance();
    const text = await main(page);
    assert.match(text, wanted);
    assert.doesNotMatch(text, /Outstanding Amount|₹0/);
    if (as !== 'OWNER') assert.doesNotMatch(text, /setup pending/i);
    assert.deepEqual(errors, []);
    await page.close();
  }
});

browserTest(
  'resident tab: billed and settled reads as fully paid; a setup pending stay is noted',
  async () => {
    lake = scope(PAID);
    const paid = await residentFinance();
    // No open invoice and no issued invoice in the history: nothing was billed, so no amount.
    assert.match(await main(paid.page), /No invoices issued/);
    await paid.page.close();

    lake = scope({});
    rent = null;
    const open = await residentFinance();
    assert.match(await main(open.page), /Overdue/);
    assert.match(await main(open.page), /Financial setup pending for the current stay/);
    assert.match(await main(open.page), /₹61,000/);
    await open.page.close();
  },
);
