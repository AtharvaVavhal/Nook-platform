// Phase 1 regression tests: the four-item navigation, the compact Home dashboard, and the financial-reassurance rules, run in
// headless Chrome against a production build and the synthetic contract server. Synthetic data only.
import assert from 'node:assert/strict';
import test, { after, before, beforeEach } from 'node:test';
import type { Browser, Page } from 'puppeteer-core';
import { buildProduction, findChrome, launch } from '../helpers/browser.js';
import { IDS, startFakeApi } from '../helpers/fake-api.js';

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
  api.agreement.status = 'ACCEPTED';
});

const WIDTHS = [320, 360, 390, 430, 768, 1440];
const money = {
  clean: {
    totalInvoiced: '25500.00',
    totalPaid: '25500.00',
    outstanding: '0.00',
    overdue: '0.00',
    nextDueDate: null,
    status: 'PAID_UP',
    invoiceCount: 3,
  },
};
const rent = (over: Record<string, unknown> = {}) => ({ data: { ...money.clean, ...over } });
const photo = (policy = 'OFF', status = 'NOT_REQUIRED') => ({
  data: {
    policy,
    status,
    present: status === 'PROVIDED',
    updatedAt: null,
    minor: false,
    guardianConsentRecorded: false,
    replaceLocked: false,
  },
});

async function openAt(hash: string, width = 390, zoom = false) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.evaluateOnNewDocument(() => {
    (window as unknown as { __name: (f: unknown) => unknown }).__name = (f) => f;
  });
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
const homeText = (page: Page) => page.$eval('#main', (el) => (el as HTMLElement).innerText);
const caughtUp = async (page: Page) => (await homeText(page)).includes('You’re all caught up');

/** Stage a fully confirmed, clear resident, then apply one change. Everything else stays clear. */
function stage(over: Record<string, { status?: number; data?: unknown }> = {}) {
  api.behavior.overrides = {
    '/me/rent-summary': rent(),
    '/me/onboarding/photo-status': photo(),
    '/me/agreements': { data: [] },
    ...over,
  };
}

test('the navigation has exactly four items: Home, Stay, Rent, Profile', { skip }, async (t) => {
  stage();
  for (const width of WIDTHS) {
    await t.test(`${width}px`, async () => {
      stage();
      const { page, close } = await openAt('/', width);
      try {
        const selector =
          width >= 1024 ? '.rp-nav .rp-nav__link' : '.rp-bottomnav .rp-bottomnav__link';
        const labels = await page.$$eval(selector, (els) =>
          els.map((e) => (e.getAttribute('aria-label') ?? e.textContent ?? '').trim()),
        );
        assert.deepEqual(labels, ['Home', 'Stay', 'Rent', 'Profile']);
        assert.equal(
          await page.$eval(`${selector}[aria-current=page]`, (e) => (e.textContent ?? '').trim()),
          'Home',
        );
      } finally {
        await close();
      }
    });
  }
});

test('every earlier address still opens, with its parent item highlighted', { skip }, async (t) => {
  stage();
  const cases: Array<[string, RegExp, string]> = [
    ['/payments', /Payments/, 'Rent'],
    [`/payments/receipt/${IDS.receipt}`, /Receipt/, 'Rent'],
    ['/deposits', /Security Deposit/, 'Rent'],
    ['/vacating-notice', /Vacating Notice/, 'Stay'],
    ['/agreement', /Agreement/, 'Stay'],
    ['/stay', /^Stay$/, 'Stay'],
    ['/rent', /Rent & Invoices/, 'Rent'],
    [`/rent/invoice/${IDS.invoice}`, /Invoice/, 'Rent'],
    ['/profile', /Profile/, 'Profile'],
  ];
  for (const [hash, title, parent] of cases) {
    await t.test(hash, async () => {
      stage();
      const { page, close } = await openAt(hash, 390);
      try {
        assert.match(await page.$eval('#page-title', (e) => e.textContent ?? ''), title);
        assert.equal(
          await page.$eval('.rp-bottomnav [aria-current=page]', (e) =>
            (e.getAttribute('aria-label') ?? '').replace(/,.*/, ''),
          ),
          parent,
        );
        assert.equal(await page.$('[role=alert]'), null);
      } finally {
        await close();
      }
    });
  }
});

test('every Home shortcut works immediately and reaches the existing page', { skip }, async (t) => {
  stage();
  for (const [name, title, hash] of [
    ['Agreement', /Agreement/, '#/agreement'],
    ['Deposit', /Security Deposit/, '#/deposits'],
    ['Vacating notice', /Vacating Notice/, '#/vacating-notice'],
  ] as const) {
    await t.test(name, async () => {
      stage();
      const { page, close } = await openAt('/', 390);
      try {
        await page.evaluate((label) => {
          const tile = Array.from(document.querySelectorAll<HTMLAnchorElement>('.rp-tile')).find(
            (a) => a.textContent?.includes(label),
          );
          tile?.click();
        }, name);
        await page.waitForFunction((h) => location.hash === h, {}, hash);
        assert.match(await page.$eval('#page-title', (e) => e.textContent ?? ''), title);
      } finally {
        await close();
      }
    });
  }
  await t.test('Payments and receipts are reachable from Home and from Rent', async () => {
    stage();
    const { page, close } = await openAt('/', 390);
    try {
      assert.equal(
        await page.$eval('.rp-card a[href="#/payments"]', (a) => a.getAttribute('href')),
        '#/payments',
      );
      await page.goto(`${api.url}/#/rent`, { waitUntil: 'networkidle0' });
      assert.ok(await page.$('a[href="#/payments"]'), 'Rent links to Payments');
    } finally {
      await close();
    }
  });
});

test('the green message appears only when everything is confirmed clear', { skip }, async () => {
  stage();
  const { page, close } = await openAt('/');
  try {
    assert.ok(await caughtUp(page));
  } finally {
    await close();
  }
});

test(
  'the green message never appears while anything is unresolved, unknown or failed',
  { skip },
  async (t) => {
    const cases: Array<[string, Record<string, { status?: number; data?: unknown }>]> = [
      [
        'historical dues with a zero invoice balance',
        {
          '/me/rent-summary': rent({
            historicalOutstanding: '12000.00',
            historicalOutstandingAsOf: '2026-11-30',
            historicalOutstandingScope: 'EXTERNAL_LEDGER',
          }),
        },
      ],
      [
        'overdue with nothing outstanding (inconsistent)',
        { '/me/rent-summary': rent({ overdue: '500.00' }) },
      ],
      [
        'a balance labelled paid up (inconsistent)',
        { '/me/rent-summary': rent({ outstanding: '500.00' }) },
      ],
      [
        'zero figures labelled overdue (inconsistent)',
        { '/me/rent-summary': rent({ status: 'OVERDUE' }) },
      ],
      ['outstanding unknown', { '/me/rent-summary': rent({ outstanding: null }) }],
      ['overdue unknown', { '/me/rent-summary': rent({ overdue: null }) }],
      ['balance failed to load', { '/me/rent-summary': { status: 500 } }],
      ['no invoices yet', { '/me/rent-summary': rent({ status: 'NO_INVOICES', invoiceCount: 0 }) }],
      [
        'financial setup pending',
        {
          '/me/rent-summary': rent({
            financialSetupPending: true,
            outstanding: null,
            overdue: null,
            totalInvoiced: null,
            totalPaid: null,
            status: 'PENDING',
            invoiceCount: 0,
          }),
        },
      ],
      ['no deposit recorded', { '/me/deposits': { data: { items: [] } } }],
      ['deposit failed to load', { '/me/deposits': { status: 500 } }],
      [
        'deposit collection outstanding',
        {
          '/me/deposits': {
            data: {
              items: [
                depositItem({
                  outstandingCollection: '3000.00',
                  settlementStatus: 'PARTIALLY_COLLECTED',
                }),
              ],
            },
          },
        },
      ],
      [
        'deposit refund pending',
        {
          '/me/deposits': {
            data: { items: [depositItem({ settlementStatus: 'REFUND_PENDING' })] },
          },
        },
      ],
      ['agreement waiting', { '/me/agreements': { data: [agreementItem('ISSUED')] } }],
      ['agreements failed to load', { '/me/agreements': { status: 500 } }],
      [
        'photo required and missing',
        { '/me/onboarding/photo-status': photo('REQUIRED', 'MISSING') },
      ],
      [
        'photo waiting for guardian consent',
        { '/me/onboarding/photo-status': photo('REQUIRED', 'AWAITING_GUARDIAN_CONSENT') },
      ],
      ['photo status failed to load', { '/me/onboarding/photo-status': { status: 500 } }],
    ];
    for (const [name, over] of cases) {
      await t.test(name, async () => {
        stage(over);
        const { page, close } = await openAt('/');
        try {
          assert.equal(await caughtUp(page), false, name);
        } finally {
          await close();
        }
      });
    }
  },
);

test(
  'historical rent stays separately labelled and is never added to the invoice balance',
  { skip },
  async () => {
    stage({
      '/me/rent-summary': rent({
        historicalOutstanding: '12000.00',
        historicalOutstandingAsOf: '2026-11-30',
        historicalOutstandingScope: 'EXTERNAL_LEDGER',
      }),
    });
    const { page, close } = await openAt('/');
    try {
      const text = await homeText(page);
      assert.match(text, /Historical rent recorded by your hostel as of 30 Nov 2026/);
      assert.match(text, /₹12,000\.00/);
      assert.match(text, /tracked separately from Nook invoices/);
      // the balance card still says zero: the historical figure was not merged into it
      assert.equal(await page.$eval('.rp-hero__amount', (e) => e.textContent), '₹0.00');
      assert.doesNotMatch(text, /₹12,000\.00\s*\n?\s*Overdue/);
      assert.equal(await caughtUp(page), false);
      assert.match(text, /Some things can’t be confirmed yet/);
    } finally {
      await close();
    }
  },
);

test('an unknown amount is shown as unknown, never as zero', { skip }, async () => {
  stage({ '/me/rent-summary': rent({ outstanding: null, overdue: null }) });
  const { page, close } = await openAt('/');
  try {
    assert.equal(await page.$eval('.rp-hero__amount', (e) => e.textContent), '—');
    assert.doesNotMatch(await homeText(page), /₹0\.00 *\n? *Overdue/);
  } finally {
    await close();
  }
});

test(
  'the server’s figures are shown exactly; overdue equal to outstanding is shown once',
  { skip },
  async () => {
    stage({
      '/me/rent-summary': rent({ outstanding: '5500.00', overdue: '5500.00', status: 'OVERDUE' }),
    });
    const { page, close } = await openAt('/');
    try {
      assert.equal(await page.$eval('.rp-hero__amount', (e) => e.textContent), '₹5,500.00');
      const meta = await page.$eval('.rp-hero__meta', (e) => (e as HTMLElement).innerText);
      assert.doesNotMatch(meta, /Overdue/);
      assert.equal(await caughtUp(page), false);
    } finally {
      await close();
    }
    stage({
      '/me/rent-summary': rent({ outstanding: '8000.00', overdue: '5500.00', status: 'OVERDUE' }),
    });
    const second = await openAt('/');
    try {
      const meta = await second.page.$eval('.rp-hero__meta', (e) => (e as HTMLElement).innerText);
      assert.match(meta, /Overdue\s*₹5,500\.00/);
    } finally {
      await second.close();
    }
  },
);

test(
  'the overdue indicator is a dot plus words, and only for a known non-zero overdue figure',
  { skip },
  async () => {
    stage({
      '/me/rent-summary': rent({ outstanding: '5500.00', overdue: '5500.00', status: 'OVERDUE' }),
    });
    let opened = await openAt('/', 390);
    try {
      assert.equal(
        await opened.page.$eval('.rp-bottomnav a[href="#/rent"]', (a) =>
          a.getAttribute('aria-label'),
        ),
        'Rent, payment overdue',
      );
      assert.ok(await opened.page.$('.rp-bottomnav .rp-dot'));
    } finally {
      await opened.close();
    }
    opened = await openAt('/', 1440);
    try {
      assert.match(
        await opened.page.$eval('.rp-nav a[href="#/rent"]', (a) => a.textContent ?? ''),
        /\(payment overdue\)/,
      );
    } finally {
      await opened.close();
    }
    for (const over of [rent(), rent({ overdue: null }), { status: 500 }]) {
      stage({ '/me/rent-summary': over });
      opened = await openAt('/', 390);
      try {
        assert.equal(
          await opened.page.$eval('.rp-bottomnav a[href="#/rent"]', (a) =>
            a.getAttribute('aria-label'),
          ),
          'Rent',
        );
        assert.equal(await opened.page.$('.rp-bottomnav .rp-dot'), null);
      } finally {
        await opened.close();
      }
    }
  },
);

test('Needs your attention lists real actions and links to the right place', { skip }, async () => {
  stage({
    '/me/agreements': { data: [agreementItem('ISSUED')] },
    '/me/onboarding/photo-status': photo('REQUIRED', 'MISSING'),
    '/me/deposits': {
      data: {
        items: [
          depositItem({
            outstandingCollection: '3000.00',
            settlementStatus: 'PARTIALLY_COLLECTED',
          }),
        ],
      },
    },
  });
  const { page, close } = await openAt('/');
  try {
    const items = await page.$$eval('.rp-attn__item', (els) =>
      els.map((e) => [
        (e.querySelector('strong')?.textContent ?? '').trim(),
        e.getAttribute('href'),
      ]),
    );
    assert.equal(items.length, 3);
    assert.deepEqual(
      items.map((i) => i[1]),
      [`#/agreement/${AGREEMENT}`, '#/profile', '#/deposits'],
    );
    assert.match(String(items[2]?.[0]), /₹3,000\.00/);
    // an action means no reassurance and no neutral card
    assert.equal(await caughtUp(page), false);
    assert.equal(await page.$('.rp-status'), null);
  } finally {
    await close();
  }
});

test('recent activity mixes payments and invoices into exactly four items', { skip }, async () => {
  stage();
  const pay = (id: string, at: string) => ({
    id,
    receiptNumber: `R-${id}`,
    paidAt: at,
    amount: '100.00',
    method: 'CASH',
    reference: null,
    status: 'COMPLETED',
    invoice: { id: IDS.invoice, number: 'INV-1' },
  });
  const inv = (id: string, at: string) => ({
    id,
    number: `INV-${id}`,
    periodStart: '2026-10-01',
    periodEnd: '2026-10-31',
    issuedAt: at,
    dueDate: '2026-11-05',
    totalAmount: '100.00',
    paidAmount: '100.00',
    outstandingAmount: '0.00',
    status: 'PAID',
  });
  const page1 = (items: unknown[]) => ({
    data: { items, pagination: { page: 1, limit: 4, total: items.length, totalPages: 1 } },
  });
  api.behavior.overrides = {
    ...api.behavior.overrides,
    '/me/payments': page1([
      pay('p1', '2026-12-08T10:00:00.000Z'),
      pay('p2', '2026-11-04T10:00:00.000Z'),
      pay('p3', '2026-10-03T10:00:00.000Z'),
    ]),
    '/me/invoices': page1([
      inv('i1', '2026-12-01T04:00:00.000Z'),
      inv('i2', '2026-11-01T04:00:00.000Z'),
      inv('i3', '2026-10-01T04:00:00.000Z'),
    ]),
  };
  const { page, close } = await openAt('/');
  try {
    const rows = await page.$$eval('.rp-card a.rp-row', (els) =>
      els.map((e) => (e.querySelector('.rp-row__title')?.textContent ?? '').trim().split(' ')[0]),
    );
    assert.deepEqual(rows, ['Payment', 'Invoice', 'Payment', 'Invoice']);
  } finally {
    await close();
  }
});

test(
  'Home has no target under 44px and no sideways scroll at every width, and at 200% text',
  { skip },
  async (t) => {
    const stageBusy = () =>
      stage({
        '/me/agreements': { data: [agreementItem('ISSUED')] },
        '/me/rent-summary': rent({
          outstanding: '5500.00',
          overdue: '5500.00',
          status: 'OVERDUE',
          historicalOutstanding: '12000.00',
          historicalOutstandingAsOf: '2026-11-30',
        }),
      });
    for (const zoom of [false, true])
      for (const width of zoom ? [320, 390] : WIDTHS) {
        await t.test(`${width}px${zoom ? ' at 200% text' : ''}`, async () => {
          stageBusy();
          const { page, close } = await openAt('/', width, zoom);
          try {
            const result = await page.evaluate(() => {
              const small: string[] = [];
              for (const el of Array.from(
                document.querySelectorAll<HTMLElement>('a[href], button'),
              )) {
                const r = el.getBoundingClientRect();
                if (r.width === 0 || r.height === 0 || el.closest('.rp-visually-hidden')) continue;
                if (el.closest('.rp-banner') && el.tagName === 'A') continue; // inline link: its hit area is extended
                if (r.height < 43.5)
                  small.push(
                    `${(el.textContent ?? '').trim().slice(0, 30)} ${Math.round(r.height)}`,
                  );
              }
              return { small, overflow: document.documentElement.scrollWidth > innerWidth + 1 };
            });
            assert.deepEqual(result.small, []);
            assert.equal(result.overflow, false);
          } finally {
            await close();
          }
        });
      }
  },
);

test(
  'keyboard: Tab reaches the attention item, shortcuts and navigation, with a visible focus ring',
  { skip },
  async () => {
    stage({ '/me/agreements': { data: [agreementItem('ISSUED')] } });
    const { page, close } = await openAt('/', 390);
    try {
      const seen: string[] = [];
      for (let i = 0; i < 30; i++) {
        await page.keyboard.press('Tab');
        seen.push(
          await page.evaluate(() => {
            const el = document.activeElement as HTMLElement | null;
            if (!el) return '';
            const s = getComputedStyle(el);
            const visible = s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0;
            return `${el.getAttribute('href') ?? el.tagName}|${visible ? 'ring' : 'noring'}`;
          }),
        );
      }
      for (const href of [
        '#/agreement/',
        '#/agreement|',
        '#/deposits',
        '#/vacating-notice',
        '#/stay',
        '#/rent',
        '#/profile',
      ])
        assert.ok(
          seen.some((s) => s.includes(href)),
          `Tab reaches ${href}: ${seen.join(', ')}`,
        );
      assert.ok(
        seen.filter((s) => s.startsWith('#/')).every((s) => s.endsWith('|ring')),
        `focus ring on every link: ${seen.join(', ')}`,
      );
      // a route change moves focus to the new page heading
      await page.evaluate(() => {
        location.hash = '#/rent';
      });
      await page.waitForFunction(() => document.activeElement?.id === 'page-title');
    } finally {
      await close();
    }
  },
);

test('Home uses no browser storage', { skip }, async () => {
  stage();
  const { page, close } = await openAt('/');
  try {
    const stored = await page.evaluate(async () => ({
      local: localStorage.length,
      session: sessionStorage.length,
      databases: (await indexedDB.databases?.())?.length ?? 0,
      caches: (await caches.keys()).length,
    }));
    assert.deepEqual(stored, { local: 0, session: 0, databases: 0, caches: 0 });
  } finally {
    await close();
  }
});

const AGREEMENT = '00000000-0000-4000-8000-000000000401';
function agreementItem(status: string) {
  return {
    id: AGREEMENT,
    agreementNo: 1,
    status,
    title: 'Hostel stay agreement',
    issuedAt: '2026-12-09T05:00:00.000Z',
    acceptedAt: null,
    supersededAt: null,
    current: true,
  };
}
function depositItem(over: Record<string, unknown> = {}) {
  return {
    id: '00000000-0000-4000-8000-000000000301',
    bookingId: '00000000-0000-4000-8000-000000000302',
    hostelName: 'Example Hostel Co',
    startDate: '2026-06-01',
    endDate: null,
    requiredAmount: '17000.00',
    collectedAmount: '14000.00',
    outstandingCollection: '0.00',
    heldBalance: '14000.00',
    deductedAmount: '0.00',
    refundedAmount: '0.00',
    settlementStatus: 'HELD',
    refundPayable: null,
    ledgerConsistent: true,
    transactions: [],
    ...over,
  };
}

test('several open vacating notices are counted, not reduced to one', { skip }, async () => {
  const notice = (id: string, status: string) => ({
    id,
    bookingId: id,
    hostelName: 'Example Hostel Co',
    submittedAt: '2026-12-10T05:00:00.000Z',
    receivedAt: null,
    intendedDepartureDate: '2027-01-31',
    noticePeriodDays: 30,
    noticeCompletionDate: '2027-01-09',
    remainingDays: 12,
    status,
    waiverReason: null,
    modificationRequestedAt: null,
    modificationReason: null,
    modifiedDepartureDate: null,
    withdrawalRequestedAt: null,
    withdrawalReason: null,
  });
  const hint = async (items: unknown[]) => {
    stage({ '/me/vacating-notices': { data: { bookings: [], items } } });
    const { page, close } = await openAt('/');
    try {
      return await page.evaluate(
        () =>
          Array.from(document.querySelectorAll('.rp-tile'))
            .find((a) => a.textContent?.includes('Vacating notice'))
            ?.querySelector('span')?.textContent ?? '',
      );
    } finally {
      await close();
    }
  };
  assert.equal(await hint([]), 'None submitted');
  assert.equal(await hint([notice('a', 'PENDING')]), 'Pending review');
  assert.equal(await hint([notice('a', 'COMPLETED'), notice('b', 'WITHDRAWN')]), 'No open notices');
  assert.equal(await hint([notice('a', 'PENDING'), notice('b', 'APPROVED')]), '2 open notices');
  assert.equal(
    await hint([notice('a', 'COMPLETED'), notice('b', 'APPROVED'), notice('c', 'WITHDRAWN')]),
    'Approved',
  );
});

test(
  'the rent summary is requested once, not on every navigation, and never stored',
  { skip },
  async () => {
    stage();
    const before = api.log.filter((e) => e.path.startsWith('/me/rent-summary')).length;
    const calls = () =>
      api.log.filter((e) => e.path.startsWith('/me/rent-summary')).length - before;
    const { page, close } = await openAt('/');
    try {
      const afterLoad = calls();
      assert.equal(afterLoad, 1, 'one request for the dashboard and the navigation together');
      for (const hash of ['#/stay', '#/', '#/profile', '#/']) {
        await page.evaluate((h) => {
          location.hash = h;
        }, hash);
        await new Promise((r) => setTimeout(r, 250));
      }
      assert.equal(
        calls(),
        afterLoad,
        'moving between screens within 30 seconds makes no extra request',
      );
      const stored = await page.evaluate(() => localStorage.length + sessionStorage.length);
      assert.equal(stored, 0);
    } finally {
      await close();
    }
  },
);

test(
  'an unknown balance never carries a Paid up badge, on Home or on Rent',
  { skip },
  async (t) => {
    const cases: Array<[string, Record<string, unknown>]> = [
      ['outstanding unknown', { outstanding: null }],
      ['overdue unknown', { overdue: null }],
      ['both unknown', { outstanding: null, overdue: null }],
      ['unreadable amount', { outstanding: 'abc' }],
    ];
    for (const [name, over] of cases)
      for (const hash of ['/', '/rent'])
        await t.test(`${name} at ${hash}`, async () => {
          stage({ '/me/rent-summary': rent({ ...over, status: 'PAID_UP' }) });
          const { page, close } = await openAt(hash);
          try {
            const text = await homeText(page);
            assert.doesNotMatch(text, /Paid up|Fully paid|all paid up/i, name);
            assert.match(text, /Not available/);
            assert.equal(await caughtUp(page), false);
          } finally {
            await close();
          }
        });
    await t.test('a contradiction is "Not confirmed", never green', async () => {
      stage({ '/me/rent-summary': rent({ outstanding: '500.00', status: 'PAID_UP' }) });
      const { page, close } = await openAt('/');
      try {
        const text = await homeText(page);
        assert.doesNotMatch(text, /Paid up|all paid up/i);
        assert.match(text, /Not confirmed/);
      } finally {
        await close();
      }
    });
  },
);

test(
  'historical dues are never described as paid up; the invoice statement is invoice-specific',
  { skip },
  async () => {
    stage({
      '/me/rent-summary': rent({
        historicalOutstanding: '12000.00',
        historicalOutstandingAsOf: '2026-11-30',
        historicalOutstandingScope: 'EXTERNAL_LEDGER',
      }),
    });
    for (const hash of ['/', '/rent']) {
      const { page, close } = await openAt(hash);
      try {
        const text = await homeText(page);
        assert.doesNotMatch(text, /all paid up|Thank you|Paid up/i, hash);
        assert.match(text, /₹12,000\.00/);
        assert.match(text, /tracked separately from Nook\s+invoices/);
        if (hash === '/') {
          assert.match(text, /All issued invoices are paid\./);
          assert.match(text, /Invoices paid/);
          assert.equal(await page.$eval('.rp-hero__amount', (e) => e.textContent), '₹0.00');
        }
      } finally {
        await close();
      }
    }
    // without historical dues the existing wording is unchanged
    stage({ '/me/rent-summary': rent() });
    const plain = await openAt('/');
    try {
      assert.match(await homeText(plain.page), /You're all paid up\. Thank you\./);
    } finally {
      await plain.close();
    }
  },
);

test(
  'a stale figure is refreshed on the next screen change, even when the resident goes straight to Rent',
  { skip },
  async () => {
    stage({
      '/me/rent-summary': rent({ outstanding: '5500.00', overdue: '5500.00', status: 'OVERDUE' }),
    });
    const calls = () => api.log.filter((e) => e.path.startsWith('/me/rent-summary')).length;
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    await page.evaluateOnNewDocument(() => {
      const real = Date.now.bind(Date);
      (window as unknown as { __skew: number }).__skew = 0;
      Date.now = () => real() + (window as unknown as { __skew: number }).__skew;
      (window as unknown as { __name: (f: unknown) => unknown }).__name = (f) => f;
    });
    await page.setViewport({ width: 390, height: 800, hasTouch: true });
    await page.setCookie({ name: 'nook_resident_session', value: 'fake', url: api.url });
    try {
      const before = calls();
      await page.goto(`${api.url}/#/profile`, { waitUntil: 'networkidle0' });
      assert.equal(calls() - before, 1);
      // the resident clears the dues elsewhere; the server now says paid up
      stage({ '/me/rent-summary': rent() });
      await page.evaluate(() => {
        location.hash = '#/stay';
      });
      await new Promise((r) => setTimeout(r, 300));
      assert.equal(calls() - before, 1, 'inside 30 seconds: no new request');
      assert.equal(
        await page.$eval('.rp-bottomnav a[href="#/rent"]', (a) => a.getAttribute('aria-label')),
        'Rent, payment overdue',
      );
      await page.evaluate(() => {
        (window as unknown as { __skew: number }).__skew = 31_000;
        location.hash = '#/rent';
      });
      await page.waitForFunction(
        () =>
          document.querySelector('.rp-bottomnav a[href="#/rent"]')?.getAttribute('aria-label') ===
          'Rent',
      );
      assert.ok(calls() - before >= 2, 'a stale figure was refreshed on the move to Rent');
    } finally {
      await ctx.close();
    }
  },
);

test('the header avatar and navigation stay usable at 200% text', { skip }, async () => {
  stage({
    '/me/rent-summary': rent({ outstanding: '5500.00', overdue: '5500.00', status: 'OVERDUE' }),
  });
  // The second pass forces a wide fallback typeface: the page must hold in the widest font a device might fall back to.
  for (const [width, wide] of [
    [320, false],
    [390, false],
    [320, true],
  ] as const) {
    const { page, close } = await openAt('/', width, true);
    if (wide)
      await page.addStyleTag({
        content: '* { font-family: "DejaVu Sans", Verdana, sans-serif !important; }',
      });
    try {
      const r = await page.evaluate(() => {
        const box = (sel: string) => {
          const el = document.querySelector(sel) as HTMLElement | null;
          const b = el?.getBoundingClientRect();
          return b ? { w: b.width, h: b.height, left: b.left, right: b.right } : null;
        };
        const avatar = box('.rp-avatar-btn');
        const initials = document.querySelector('.rp-avatar') as HTMLElement | null;
        const cut = initials ? initials.scrollWidth > initials.clientWidth + 0.5 : true;
        const links = Array.from(document.querySelectorAll('.rp-bottomnav__link')).map((a) => {
          const b = a.getBoundingClientRect();
          const label = a.querySelector('span:not(.rp-bottomnav__icon)') as HTMLElement | null;
          return {
            h: b.height,
            left: b.left,
            right: b.right,
            clipped: label ? label.scrollWidth > label.clientWidth : false,
          };
        });
        return { avatar, cut, links, vw: innerWidth };
      });
      assert.ok(
        r.avatar && r.avatar.w >= 44 && r.avatar.h >= 44,
        `avatar target ${JSON.stringify(r.avatar)} at ${width}px`,
      );
      assert.ok(
        r.avatar && r.avatar.right <= r.vw + 0.5 && r.avatar.left >= 0,
        'avatar inside the screen',
      );
      assert.equal(r.cut, false, 'the initials fit inside the avatar');
      assert.equal(r.links.length, 4);
      for (const l of r.links) {
        assert.ok(l.h >= 44, `nav target ${l.h}`);
        assert.ok(l.left >= -0.5 && l.right <= r.vw + 0.5, 'nav item inside the screen');
        assert.equal(l.clipped, false, 'nav label is not cut off');
      }
    } finally {
      await close();
    }
  }
});
