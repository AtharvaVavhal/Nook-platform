// Phase 3A and 3B regression tests: historical rent on Home and Rent, and unverified deposit totals on Home and Deposit.
// Headless Chrome against a production build and the synthetic contract server. Synthetic data only.
import assert from 'node:assert/strict';
import test, { after, before, beforeEach } from 'node:test';
import type { Browser, Page } from 'puppeteer-core';
import { buildProduction, findChrome, launch } from '../helpers/browser.js';
import { startFakeApi } from '../helpers/fake-api.js';

const chrome = findChrome();
const skip = chrome
  ? false
  : 'no Chrome/Chromium found (set CHROME_PATH to run the browser regression tests)';
let api: Awaited<ReturnType<typeof startFakeApi>>;
let browser: Browser;
before(async () => {
  if (!chrome) return;
  api = await startFakeApi(buildProduction());
  browser = await launch(chrome);
});
after(async () => {
  await browser?.close();
  await api?.close();
});
beforeEach(() => {
  if (!api) return;
  api.behavior.dataset = 'normal';
  api.behavior.financialPending = false;
  api.behavior.overrides = {};
  api.behavior.delays = {};
  api.agreement.status = 'ACCEPTED';
});

type Overrides = Record<string, { status?: number; data?: unknown }>;
const WIDTHS = [320, 360, 390, 430, 768, 1440];
const HISTORICAL = {
  historicalOutstanding: '12000.00',
  historicalOutstandingAsOf: '2026-11-30',
  historicalOutstandingScope: 'EXTERNAL_LEDGER',
};
const PAID = {
  totalInvoiced: '8000.00',
  totalPaid: '8000.00',
  outstanding: '0.00',
  overdue: '0.00',
  nextDueDate: null,
  status: 'PAID_UP',
  invoiceCount: 1,
};
const NONE = {
  ...PAID,
  totalInvoiced: '0.00',
  totalPaid: '0.00',
  status: 'NO_INVOICES',
  invoiceCount: 0,
};
const rent = (over: Record<string, unknown> = {}) => ({ data: { ...PAID, ...over } });
const entry = (over: Record<string, unknown> = {}) => ({
  id: 't1',
  type: 'COLLECTION',
  amount: '9100.00',
  recordedAt: '2026-06-01T05:00:00.000Z',
  transactionDate: '2026-06-01',
  opening: false,
  reversal: false,
  reversed: false,
  residentReason: null,
  ...over,
});
// Every total is a different figure, so that a leaked one can be found in the page text.
const TOTALS = {
  collectedAmount: '14100.00',
  outstandingCollection: '3200.00',
  heldBalance: '11300.00',
  deductedAmount: '2400.00',
  refundedAmount: '1500.00',
  refundPayable: '11300.00',
};
const HIDDEN = /14,100|3,200|11,300|2,400|1,500/;
const deposit = (over: Record<string, unknown> = {}) => ({
  id: '00000000-0000-4000-8000-000000000301',
  bookingId: '00000000-0000-4000-8000-000000000302',
  hostelName: 'Example Hostel Co',
  startDate: '2026-06-01',
  endDate: null,
  requiredAmount: '17000.00',
  ...TOTALS,
  settlementStatus: 'REFUND_PENDING',
  ledgerConsistent: false,
  transactions: [entry(), entry({ id: 't2', amount: '700.00', reversed: true })],
  ...over,
});
const deposits = (...items: unknown[]) => ({ data: { items } });

function stage(over: Overrides = {}) {
  api.behavior.overrides = { '/me/rent-summary': rent(), '/me/agreements': { data: [] }, ...over };
}

async function open(hash: string, width = 390, zoom = false) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width, height: 800, deviceScaleFactor: 1, hasTouch: width < 1024 });
  await page.setCookie({ name: 'nook_resident_session', value: 'fake', url: api.url });
  await page.goto(`${api.url}/#${hash}`, { waitUntil: 'networkidle0' });
  await page.waitForSelector('h1#page-title');
  if (zoom)
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
    });
  return { page, close: () => ctx.close() };
}
const text = (page: Page) =>
  page.$eval('#main', (el) => (el as HTMLElement).innerText.replace(/\s+/g, ' '));
async function textAt(hash: string) {
  const { page, close } = await open(hash);
  try {
    return await text(page);
  } finally {
    await close();
  }
}
const count = (value: string, pattern: string) => value.split(pattern).length - 1;
const NOTE = 'Historical rent recorded by your hostel';
const REASSURANCE = /all caught up|all paid up|Nothing due/i;

for (const hash of ['/', '/rent']) {
  const name = hash === '/' ? 'Home' : 'Rent';

  test(
    `${name}: historical rent is shown once, as recorded, in every invoice state`,
    { skip },
    async () => {
      const states: Array<[string, Record<string, unknown>]> = [
        ['no invoices', NONE],
        ['paid up', PAID],
        ['due', { ...PAID, outstanding: '5500.00', status: 'DUE', nextDueDate: '2027-02-05' }],
        ['overdue', { ...PAID, outstanding: '5500.00', overdue: '5500.00', status: 'OVERDUE' }],
      ];
      for (const [label, state] of states) {
        stage({ '/me/rent-summary': rent({ ...state, ...HISTORICAL }) });
        const seen = await textAt(hash);
        assert.equal(count(seen, NOTE), 1, `${label}: ${seen}`);
        assert.match(seen, /as of 30 Nov 2026 ?: ₹12,000\.00/, label);
        assert.match(
          seen,
          /tracked separately from Nook invoices .* may not be what you owe now/,
          label,
        );
        assert.equal(count(seen, '12,000'), 1, `${label}: the figure appears nowhere else`);
        assert.doesNotMatch(seen, /17,500|all caught up|all paid up|Nothing due/i, label);
      }
    },
  );

  test(`${name}: a missing date is left out; unreadable values show a dash`, { skip }, async () => {
    stage({ '/me/rent-summary': rent({ historicalOutstanding: '12000.00' }) });
    assert.match(await textAt(hash), /recorded by your hostel ?: ₹12,000\.00/);
    stage({
      '/me/rent-summary': rent({
        historicalOutstanding: 'n/a',
        historicalOutstandingAsOf: '2026-13-45',
      }),
    });
    const seen = await textAt(hash);
    assert.match(seen, /as of — ?: —\./);
    assert.doesNotMatch(seen, /NaN|Invalid|undefined|null/);
  });

  test(
    `${name}: no note without a figure, for a zero, or while loading and after a failure`,
    { skip },
    async () => {
      for (const over of [rent(), rent({ historicalOutstanding: '0.00' }), { status: 500 }]) {
        stage({ '/me/rent-summary': over });
        assert.doesNotMatch(await textAt(hash), /Historical rent/);
      }
      stage({
        '/me/rent-summary': rent({
          financialSetupPending: true,
          outstanding: null,
          overdue: null,
          totalInvoiced: null,
          totalPaid: null,
          status: 'PENDING',
        }),
      });
      const pending = await textAt(hash);
      assert.match(pending, /Financial setup pending/);
      assert.doesNotMatch(pending, /Historical rent recorded/);
      assert.doesNotMatch(pending, REASSURANCE);
    },
  );
}

test('Rent: "Nothing due" needs paid invoices and no historical rent', { skip }, async () => {
  stage();
  assert.match(await textAt('/rent'), /Next due date Nothing due/i);
  stage({ '/me/rent-summary': rent(HISTORICAL) });
  assert.match(await textAt('/rent'), /Next due date No invoice due/i);
  stage({
    '/me/rent-summary': rent({ outstanding: '500.00', overdue: '500.00', status: 'OVERDUE' }),
  });
  assert.match(await textAt('/rent'), /Next due date —/i);
});

test(
  'Deposit: unverified totals are hidden; the requirement and the history stay',
  { skip },
  async () => {
    const flags: Array<[string, unknown]> = [
      ['false', false],
      ['missing', undefined],
      ['text', 'true'],
      ['number', 1],
      ['null', null],
    ];
    for (const [label, flag] of flags) {
      stage({ '/me/deposits': deposits(deposit({ ledgerConsistent: flag })) });
      const seen = await textAt('/deposits');
      assert.match(seen, /Deposit under review/, label);
      assert.match(seen, /Required deposit ₹17,000\.00/i, label);
      assert.match(seen, /₹9,100\.00/, `${label}: history stays`);
      assert.match(seen, /₹700\.00/, `${label}: reversed entry stays`);
      assert.match(seen, /not a confirmed balance/, label);
      assert.doesNotMatch(seen, HIDDEN, label);
      assert.doesNotMatch(
        seen,
        /Total collected|Currently held|Outstanding collection|Total deductions|Total refunds|Refund payable|Refund pending|settlement is pending|excluded from/i,
        label,
      );
    }
  },
);

test(
  'Deposit: a verified deposit is unchanged and keeps its own figures beside an unverified one',
  { skip },
  async () => {
    stage({
      '/me/deposits': deposits(
        deposit(),
        deposit({
          id: '00000000-0000-4000-8000-000000000303',
          hostelName: 'Second Example Hostel',
          ledgerConsistent: true,
          heldBalance: '8800.00',
          transactions: [],
        }),
      ),
    });
    const seen = await textAt('/deposits');
    assert.equal(count(seen, 'Deposit under review'), 1);
    assert.equal(count(seen, 'Currently held'), 1);
    assert.match(seen, /Currently held ₹8,800\.00/i);
  },
);

test(
  'Home: an unverified deposit shows no amount, no action and no reassurance',
  { skip },
  async () => {
    const verified = deposit({
      id: '00000000-0000-4000-8000-000000000303',
      ledgerConsistent: true,
      outstandingCollection: '0.00',
      settlementStatus: 'HELD',
    });
    for (const items of [[deposit()], [deposit(), verified]]) {
      stage({ '/me/deposits': deposits(...items) });
      const seen = await textAt('/');
      assert.match(seen, /Deposit Deposit under review/);
      assert.match(seen, /can’t be confirmed yet/);
      assert.match(seen, /All issued invoices are paid\./);
      assert.doesNotMatch(seen, /all paid up/i);
      assert.doesNotMatch(seen, HIDDEN);
      assert.doesNotMatch(seen, /all caught up|still to be collected| held/i);
    }
  },
);

test(
  'failed and malformed deposit answers never show figures or reassurance',
  { skip },
  async () => {
    const bad: Array<[string, { status?: number; data?: unknown }]> = [
      ['server error', { status: 500 }],
      ['no data', { data: null }],
      ['items not a list', { data: { items: 'x' } }],
      ['empty item', { data: { items: [null] } }],
      ['history not a list', { data: { items: [deposit({ transactions: null })] } }],
    ];
    for (const [label, answer] of bad) {
      stage({ '/me/deposits': answer });
      const home = await textAt('/');
      assert.match(home, /Deposit Not available/, label);
      assert.doesNotMatch(home, /all caught up/i, label);
      assert.doesNotMatch(home, HIDDEN, label);
      const page = await textAt('/deposits');
      assert.match(page, /Try again/, label);
      assert.doesNotMatch(page, /Required deposit|No deposit recorded/, label);
    }
  },
);

test('the new states fit every width, and 320 and 390 at 200% text', { skip }, async () => {
  for (const zoom of [false, true])
    for (const width of zoom ? [320, 390] : WIDTHS)
      for (const hash of ['/', '/rent', '/deposits']) {
        stage({
          '/me/rent-summary': rent({ ...NONE, ...HISTORICAL }),
          '/me/deposits': deposits(deposit()),
        });
        const { page, close } = await open(hash, width, zoom);
        try {
          const over = await page.evaluate(
            () => document.documentElement.scrollWidth - window.innerWidth,
          );
          assert.ok(over <= 1, `${hash} at ${width}${zoom ? ' 200%' : ''}: ${over}px sideways`);
        } finally {
          await close();
        }
      }
});
