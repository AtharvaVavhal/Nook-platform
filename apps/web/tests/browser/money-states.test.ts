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
  /** This month's invoices and payments, when they differ from "as many as were ever issued". */
  monthInvoices?: number;
  monthPayments?: number;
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
let history: { status: string }[];
/** More invoices exist than the first page holds. */
let historyTotal: number | null;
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
  history = [];
  historyTotal = null;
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
      bookableBeds: 1,
      occupancyPercent: 50,
      byFloor: [],
      anomalies: { occupiedOutOfService: 0, stayNeedsReview: 0 },
    },
    tenants: null,
    bookings: null,
    activity: null,
    setupCoverage: coverage(s),
    departures: { count: 0, items: [] },
    noticesToDecide: { count: 0, items: [] },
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
  collected: invoices || s.monthPayments ? s.collected : '0.00',
  waived: '0.00',
  outstanding: invoices ? s.monthUnpaid : '0.00',
  overdue: '0.00',
  invoiceCount: invoices,
  paymentCount: s.monthPayments ?? (invoices ? 1 : 0),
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
        months: [month('2000-01', org, 0), month(MONTH, org, org.monthInvoices ?? org.invoices)],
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
  // Setup counts missing everywhere: the list's own source fails too.
  if (url.pathname === '/residents/financial-setup' && omit.includes('setupCoverage'))
    return { status: 500, body: { message: 'Synthetic failure' } };
  if (url.pathname === '/residents/financial-setup')
    return {
      body: {
        summary: {
          ...(url.searchParams.get('propertyId') === LAKE
            ? lake
            : url.searchParams.get('propertyId')
              ? scope({ ...UNBILLED })
              : org
          ).coverage,
          verificationRequired: 0,
          readinessPercent: 60,
        },
        items: [],
        total: 0,
        page: 1,
        limit: 20,
        totalPages: 0,
      },
    };
  if (url.pathname === '/finance/invoices')
    return {
      body: {
        items: history.map((invoice, n) => ({
          id: id(700 + n),
          number: `INV-${n}`,
          residentName: 'Test Resident',
          periodStart: '2000-01-01',
          periodEnd: '2000-01-31',
          dueDate: '2000-01-05',
          amount: '8000.00',
          balance: '0.00',
          cashReceived: '8000.00',
          adjustmentTotal: '0.00',
          ...invoice,
        })),
        total: historyTotal ?? history.length,
        page: 1,
        limit: 100,
        totalPages: 1,
      },
    };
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
    assert.doesNotMatch(text, /All issued invoices paid|Fully paid|paid up/i, hash);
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
    assert.doesNotMatch(text, /All issued invoices paid|Fully paid|paid up/i, hash);
    noRupees(text);
    await page.close();
  }
});

browserTest('everything paid: zero is shown, and said to be paid', async () => {
  org = scope(PAID);
  lake = scope(PAID);
  for (const hash of [`#overview/${LAKE}`, '#finance', '#finance/outstanding']) {
    const { page } = await open(hash);
    assert.match(await main(page), /All issued invoices paid/, hash);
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
  assert.doesNotMatch(text, /All issued invoices paid|Fully paid|paid up|₹/i);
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
  'resident tab: a settled invoice reads as fully paid, a void one as never billed',
  async () => {
    lake = scope(PAID);
    history = [{ status: 'PAID' }];
    const paid = await residentFinance();
    assert.match(await main(paid.page), /All issued invoices paid/);
    assert.match(await main(paid.page), /Outstanding Amount\s+₹0/);
    await paid.page.close();

    history = [{ status: 'CANCELLED' }, { status: 'DRAFT' }];
    const none = await residentFinance();
    assert.match(await main(none.page), /No invoices issued/);
    assert.doesNotMatch(await main(none.page), /Outstanding Amount|All issued invoices paid/);
    await none.page.close();
  },
);

browserTest(
  'resident tab: earlier billing stays visible while the current stay awaits setup',
  async () => {
    rent = null;
    const { page } = await residentFinance();
    const text = await main(page);
    assert.match(text, /Overdue/);
    assert.match(text, /Financial setup pending for the current stay/);
    assert.match(text, /₹61,000/);
    await page.close();
  },
);

browserTest('no invoices this month, older ones unpaid', async () => {
  org = scope({ invoiced: '0.00', collected: '0.00', monthUnpaid: '0.00', monthInvoices: 0 });
  lake = scope({ invoiced: '0.00', collected: '0.00', monthUnpaid: '0.00' });
  const overview = await open('#finance');
  assert.equal(await stat(overview.page, 'Invoiced'), '₹0.00');
  assert.equal(await stat(overview.page, 'Outstanding (all months)'), '₹61,000.00');
  assert.match(await main(overview.page), /No invoices have been issued for/);
  assert.doesNotMatch(await main(overview.page), /All issued invoices paid|No invoices issued/);
  await overview.page.close();

  const panel = await open(`#overview/${LAKE}`);
  assert.equal(await stat(panel.page, 'Outstanding (all months)'), '₹61,000.00');
  assert.doesNotMatch(await money(panel.page), /All issued invoices paid|No invoices issued/);
  await panel.page.close();
});

browserTest('no invoices this month, payments received for earlier ones', async () => {
  org = scope({
    invoiced: '0.00',
    collected: '9000.00',
    monthUnpaid: '0.00',
    monthInvoices: 0,
    monthPayments: 2,
  });
  const overview = await open('#finance');
  assert.equal(await stat(overview.page, 'Collected'), '₹9,000.00');
  assert.match(await main(overview.page), /No invoices have been issued for/);
  await overview.page.close();

  const report = await open('#finance/reports');
  const row = await report.page.$eval('tbody tr', (el) => (el as HTMLElement).innerText);
  assert.match(row, /No invoices/);
  assert.match(row, /₹9,000\.00/);
  assert.doesNotMatch(row, /₹0\.00/);
  await report.page.close();
});

browserTest('this month fully paid, older dues open: never called fully paid', async () => {
  org = scope({ monthUnpaid: '0.00', collected: '40000.00' });
  lake = scope({ monthUnpaid: '0.00', collected: '40000.00' });
  for (const hash of [`#overview/${LAKE}`, '#finance']) {
    const { page } = await open(hash);
    assert.equal(await stat(page, 'Month unpaid'), '₹0.00', hash);
    assert.equal(await stat(page, 'Outstanding (all months)'), '₹61,000.00', hash);
    assert.match(await main(page), /Overdue/);
    assert.doesNotMatch(await main(page), /All issued invoices paid/, hash);
    await page.close();
  }
});

browserTest('partial setup with nothing outstanding: paid, and said to be partial', async () => {
  const partial = { ...PAID, coverage: { eligible: 10, completed: 6, pending: 4 } };
  org = scope(partial);
  lake = scope(partial);
  for (const hash of [`#overview/${LAKE}`, '#finance', '#finance/outstanding']) {
    const { page } = await open(hash);
    const text = await main(page);
    assert.match(text, /All issued invoices paid/, hash);
    assert.match(text, /Partial coverage/, hash);
    assert.match(text, /6 of 10 residents are set up/, hash);
    assert.equal(await stat(page, 'Outstanding (all months)'), '₹0.00', hash);
    await page.close();
  }
});

browserTest(
  'coverage absent from the response: silent for a manager, flagged to an owner',
  async () => {
    omit = ['setupCoverage'];
    const screens = [`#overview/${LAKE}`, '#finance', '#finance/outstanding', '#finance/reports'];
    role = 'PROPERTY_MANAGER';
    for (const hash of screens) {
      const { page, errors } = await open(hash);
      const text = (await main(page)).replace(/^Setup$/m, '');
      noSetupWords(text);
      assert.match(text, /₹/, hash);
      assert.deepEqual(errors, []);
      await page.close();
    }
    role = 'OWNER';
    for (const hash of screens) {
      const { page } = await open(hash);
      assert.match(await main(page), /Setup coverage could not be checked/, hash);
      await page.close();
    }
  },
);

browserTest(
  'one-property list whose dashboard request fails: shown, flagged and retryable',
  async () => {
    for (const as of ['OWNER', 'PROPERTY_MANAGER']) {
      role = as;
      fail = /dashboard/;
      const { page, errors } = await open(`#finance/outstanding/${LAKE}`);
      assert.equal(await stat(page, 'Outstanding (all months)'), '₹61,000.00', as);
      const text = await main(page);
      assert.match(text, /One property only/);
      assert.match(text, /property’s name|property's name/);
      assert.doesNotMatch(text, /All issued invoices paid/);
      fail = null;
      await page.locator('.money-cover button').click();
      await page.waitForFunction(() => document.body.innerText.includes('Lakeview only'));
      assert.deepEqual(errors, []);
      await page.close();
    }
    lake = scope(PAID);
    fail = /dashboard/;
    const zero = await open(`#finance/outstanding/${LAKE}`);
    assert.match(await main(zero.page), /could not be confirmed/);
    assert.doesNotMatch(await main(zero.page), /₹|All issued invoices paid|Fully paid|paid up/);
    await zero.page.close();
  },
);

/** Holds back the first property's responses so they arrive after the second's. */
async function slowFor(page: Page, propertyId: string) {
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    const delay = request.url().includes(propertyId) ? 600 : 0;
    setTimeout(() => void request.continue(), delay);
  });
}

browserTest(
  'switching property quickly never leaves the other property\u2019s money on screen',
  async () => {
    for (const [from, to] of [
      [(id_: string) => `#overview/${id_}`, 'dashboard'],
      [(id_: string) => `#finance/outstanding/${id_}`, 'outstanding'],
    ] as const) {
      const { page, errors } = await open(from(HILL));
      await slowFor(page, LAKE);
      const go = (hash: string) => page.evaluate((h) => void (window.location.hash = h), hash);
      await go(from(LAKE));
      await new Promise((resolve) => setTimeout(resolve, 100));
      await go(from(HILL));
      await new Promise((resolve) => setTimeout(resolve, 1200));
      const text = await main(page);
      if (to === 'dashboard') {
        assert.match(await money(page), /Hillside only/);
        assert.doesNotMatch(await money(page), /61,000|Lakeview/);
      } else {
        // The mock lists organization totals for any property other than the first.
        assert.equal(await stat(page, 'Outstanding (all months)'), '₹1,30,500.00');
        assert.doesNotMatch(text, /61,000|Lakeview only/);
      }
      assert.deepEqual(errors, []);
      await page.close();
    }
  },
);

// -------------------------------------------------------------------------- layout and keyboard

/** Browser zoom shrinks the CSS viewport: 200% of 1440×900 is 720×450, and of 1280×800 is 640×400. */
const SIZES = [
  ...[320, 360, 390, 430, 768, 1440].map((width) => ({ name: `${width}px`, width, height: 844 })),
  { name: '200% of 1440', width: 720, height: 450 },
  { name: '200% of 1280', width: 640, height: 400 },
];

const SCREENS = [
  `#overview/${LAKE}`,
  '#finance',
  '#finance/outstanding',
  `#finance/outstanding/${LAKE}`,
  '#finance/reports',
  '#finance/deposits',
  'resident',
] as const;

/** Long amounts are the ones that clip. */
function worstCase() {
  const big = {
    invoiced: '99999999.00',
    collected: '98765432.50',
    monthUnpaid: '12345678.00',
    outstanding: '99999999.99',
    overdue: '88888888.88',
    coverage: { eligible: 1000, completed: 600, pending: 400 },
  };
  org = scope(big);
  lake = scope(big);
  history = [{ status: 'ISSUED' }];
}

async function visit(screen: (typeof SCREENS)[number], size: (typeof SIZES)[number]) {
  if (screen !== 'resident') return open(screen, size as (typeof VIEWPORTS)[number]);
  const opened = await open(`#residents/${RESIDENT}/profile`, size as (typeof VIEWPORTS)[number]);
  await opened.page.waitForSelector('.profile-tab');
  await opened.page.$$eval('.profile-tab', (tabs) =>
    (tabs.find((el) => el.textContent?.includes('Financial')) as HTMLElement).click(),
  );
  await opened.page.waitForNetworkIdle();
  return opened;
}

/** The part of the page this change touches: the finance panel on the dashboard, the whole screen elsewhere. */
const rootOf = (screen: string) => (screen.startsWith('#overview') ? '#dash-finance' : '#main');

function layoutProblems(page: Page, selector: string) {
  return page.evaluate((selector) => {
    const problems: string[] = [];
    const width = document.documentElement.clientWidth;
    if (document.documentElement.scrollWidth > width)
      problems.push(`page scrolls sideways by ${document.documentElement.scrollWidth - width}px`);
    const marked = document.querySelector(selector)!;
    const root = selector === '#dash-finance' ? marked.closest('section')! : marked;
    for (const el of root.querySelectorAll<HTMLElement>(
      'strong, h2, h3, p, span, a, button, input, select, label, .money-cover, .money-empty',
    )) {
      const box = el.getBoundingClientRect();
      // Visually hidden text and anything inside a table or tab strip that scrolls on purpose are reachable.
      if (box.width <= 1 || box.height <= 1) continue;
      let scrolls = false;
      for (let p = el.parentElement; p && p !== document.body; p = p.parentElement)
        if (/auto|scroll/.test(getComputedStyle(p).overflowX)) scrolls = true;
      if (scrolls) continue;
      const label = `${el.tagName.toLowerCase()}.${el.className} "${el.textContent!.trim().slice(0, 40)}"`;
      if (box.right > width + 1 || box.left < -1) problems.push(`off screen: ${label}`);
      const style = getComputedStyle(el);
      if (style.display !== 'inline' && el.scrollWidth > el.clientWidth + 1)
        problems.push(`content wider than its box: ${label}`);
    }
    return problems;
  }, selector);
}

browserTest('no amount, label or control is clipped at any width or at 200% zoom', async () => {
  const found: string[] = [];
  for (const state of ['amounts', 'nothing billed']) {
    if (state === 'amounts') worstCase();
    else {
      const none = { ...UNBILLED, coverage: { eligible: 1000, completed: 0, pending: 1000 } };
      org = scope(none);
      lake = scope(none);
      residentBilled = false;
      rent = null;
      history = [];
    }
    for (const screen of SCREENS)
      for (const size of SIZES) {
        const { page, errors } = await visit(screen, size);
        for (const problem of await layoutProblems(page, rootOf(screen)))
          found.push(`${state} · ${screen.slice(0, 22)} · ${size.name}: ${problem}`);
        assert.deepEqual(errors, []);
        await page.close();
      }
  }
  assert.deepEqual(found, []);
});

browserTest(
  'every control on the money screens is reachable by keyboard and shows focus',
  async () => {
    const found: string[] = [];
    for (const state of ['amounts', 'nothing billed']) {
      if (state === 'amounts') worstCase();
      else {
        const none = { ...UNBILLED, coverage: { eligible: 10, completed: 0, pending: 10 } };
        org = scope(none);
        lake = scope(none);
        residentBilled = false;
        rent = null;
        history = [];
      }
      for (const screen of SCREENS)
        for (const size of [SIZES[5]!, SIZES[2]!]) {
          const { page } = await visit(screen, size);
          const wanted = await page.evaluate((selector) => {
            const marked = document.querySelector(selector)!;
            const root = selector === '#dash-finance' ? marked.closest('section')! : marked;
            const controls = [
              ...root.querySelectorAll<HTMLElement>('a[href], button, input, select, summary'),
            ].filter(
              (el) =>
                el.getClientRects().length > 0 &&
                !(el as HTMLButtonElement).disabled &&
                getComputedStyle(el).visibility !== 'hidden',
            );
            controls.forEach((el, i) => el.setAttribute('data-key', String(i)));
            return controls.map((el) => (el.textContent || el.tagName).trim().slice(0, 40));
          }, rootOf(screen));
          const reached = new Set<number>();
          await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
          await page.mouse.click(1, 1);
          for (let i = 0; i < 140 && reached.size < wanted.length; i++) {
            await page.keyboard.press('Tab');
            const focus = await page.evaluate(() => {
              const el = document.activeElement as HTMLElement;
              const style = getComputedStyle(el);
              return {
                key: el.getAttribute('data-key'),
                visible:
                  // A date field's own picker button gets the browser's ring, which the page cannot see.
                  !el.matches(':focus') ||
                  (style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0) ||
                  style.boxShadow !== 'none',
              };
            });
            if (focus.key === null) continue;
            reached.add(Number(focus.key));
            if (!focus.visible)
              found.push(
                `${screen.slice(0, 22)} ${size.name}: no focus ring on ${wanted[+focus.key]}`,
              );
          }
          wanted.forEach((label, i) => {
            if (!reached.has(i))
              found.push(`${screen.slice(0, 22)} ${size.name}: not reached ${label}`);
          });
          await page.close();
        }
    }
    assert.deepEqual([...new Set(found)], []);
  },
);

browserTest('the drill-down works from the keyboard', async () => {
  const { page } = await open(`#overview/${LAKE}`);
  await page.focus('#dash-finance ~ * a.outline-button, a.outline-button[href*="outstanding/"]');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.body.innerText.includes('Lakeview only'));
  await page.close();
});

browserTest('financial setup keeps two summary cards to a row on a phone', async () => {
  const { page } = await open('#finance/setup', VIEWPORTS[1]);
  await page.waitForSelector('.res-stats .fin-stat');
  const tops = await page.$$eval('.res-stats .fin-stat', (cards) =>
    cards.map((card) => Math.round(card.getBoundingClientRect().top)),
  );
  assert.equal(tops[0], tops[1], String(tops));
  await page.close();
});

// Font widths differ between machines, so this uses a name long enough to overflow with any of them.
browserTest('a long property name wraps inside the drill-down link on a narrow phone', async () => {
  const { page } = await open(`#overview/${LAKE}`, {
    name: '320',
    width: 320,
    height: 800,
  } as (typeof VIEWPORTS)[number]);
  const fit = await page.$eval('.money-link', (el) => {
    el.textContent = 'View outstanding invoices for Sunrise Lakeview Residency for Working Women';
    const box = el.getBoundingClientRect();
    return {
      overflow: el.scrollWidth - el.clientWidth,
      past: box.right - document.documentElement.clientWidth,
    };
  });
  assert.ok(fit.overflow <= 1 && fit.past <= 0, JSON.stringify(fit));
  await page.close();
});

// -------------------------------------------------------------- the paid label, every state, both roles

const PARTIAL = { eligible: 10, completed: 6, pending: 4 };
const NONE_SET_UP = { eligible: 10, completed: 0, pending: 10 };
const PAID_LABEL = /All issued invoices paid/;

interface Case {
  name: string;
  paid: boolean;
  apply: () => void;
}

const billedAs = (part: Partial<Scope>, invoice: string) => () => {
  org = scope(part);
  lake = scope(part);
  history = [{ status: invoice }];
};
const unbilled = (coverage: Scope['coverage']) => () => {
  org = scope({ ...UNBILLED, coverage });
  lake = scope({ ...UNBILLED, coverage });
  residentBilled = false;
  rent = coverage.completed === 0 ? null : '8000.00';
};

const CASES: Case[] = [
  { name: 'nobody set up', paid: false, apply: unbilled(NONE_SET_UP) },
  { name: 'set up, no invoices', paid: false, apply: unbilled(scope({}).coverage) },
  { name: 'all paid, everyone set up', paid: true, apply: billedAs(PAID, 'PAID') },
  {
    name: 'all paid, partial setup',
    paid: true,
    apply: billedAs({ ...PAID, coverage: PARTIAL }, 'PAID'),
  },
  {
    name: 'outstanding, not overdue',
    paid: false,
    apply: billedAs({ overdue: '0.00', coverage: PARTIAL }, 'ISSUED'),
  },
  { name: 'overdue', paid: false, apply: billedAs({ coverage: PARTIAL }, 'OVERDUE') },
  {
    name: 'requests fail',
    paid: false,
    apply: () => {
      fail = /dashboard|reports|outstanding|stay-summary/;
    },
  },
];

const PAID_SCREENS = [
  `#overview/${LAKE}`,
  '#finance',
  '#finance/outstanding',
  `#finance/outstanding/${LAKE}`,
  'resident',
] as const;

for (const as of ['OWNER', 'PROPERTY_MANAGER']) {
  for (const scenario of CASES) {
    browserTest(`paid label · ${as} · ${scenario.name}`, async () => {
      for (const screen of PAID_SCREENS) {
        role = as;
        scenario.apply();
        const { page, errors } =
          screen === 'resident' ? await residentFinance() : await open(screen);
        const text = await main(page);
        const where = `${screen.slice(0, 22)}: ${text.slice(0, 600)}`;
        assert.doesNotMatch(text, /Fully paid|paid up/i, where);
        if (scenario.paid) assert.match(text, PAID_LABEL, where);
        else assert.doesNotMatch(text, PAID_LABEL, where);
        // The Setup tab and nothing else may use the word for a manager: nothing about who is set up.
        if (as === 'PROPERTY_MANAGER') noSetupWords(text);
        else if (scenario.name === 'all paid, partial setup' && screen !== 'resident')
          assert.match(text, /6 of 10 residents are set up/, where);
        assert.deepEqual(errors, []);
        await page.close();
      }
    });
  }
}

browserTest('resident tab: a paid label needs an issued invoice that was seen', async () => {
  lake = scope(PAID);
  history = Array.from({ length: 100 }, () => ({ status: 'DRAFT' }));
  historyTotal = 140;
  const { page } = await residentFinance();
  assert.doesNotMatch(await main(page), PAID_LABEL);
  await page.close();
});
