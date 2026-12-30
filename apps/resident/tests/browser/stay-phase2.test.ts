// Phase 2 regression tests: the Stay page (current, upcoming, previous, account-level agreement and notices), in headless Chrome
// against a production build and the synthetic contract server. Synthetic data only.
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
  api.behavior.overrides = {};
  api.behavior.delays = {};
  api.agreement.status = 'ACCEPTED';
});

type Ov = Record<string, { status?: number; data?: unknown }>;
const cur = (o: Record<string, unknown> = {}) => ({
  hostelName: 'Example Hostel Co',
  organizationName: 'Example Hostel Co',
  roomNumber: '204',
  bedNumber: 'B2',
  checkInDate: '2026-06-01T05:00:00.000Z',
  expectedCheckOutDate: '2027-05-31',
  monthlyRent: '8500.00',
  upcomingRent: [{ effectiveMonth: '2027-03', amount: '9000.00' }],
  stayStatus: 'ACTIVE',
  ...o,
});
const up = (o: Record<string, unknown> = {}) => ({
  hostelName: 'Example Hostel Co',
  roomNumber: '311',
  bedNumber: 'B1',
  startDate: '2027-01-10',
  endDate: null,
  monthlyRent: '8500.00',
  stage: 'ADMITTED_AWAITING_CHECK_IN',
  ...o,
});
const stay = (o: Record<string, unknown>) => ({
  data: { status: 'CURRENT', current: null, upcoming: [], lastStay: null, ...o },
});
const notice = (id: string, status: string, o: Record<string, unknown> = {}) => ({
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
  ...o,
});
const agr = (n: number, first = 'ACCEPTED') => ({
  data: Array.from({ length: n }, (_, i) => ({
    id: `00000000-0000-4000-8000-0000000004${String(i).padStart(2, '0')}`,
    agreementNo: n - i,
    status: i === 0 ? first : 'SUPERSEDED',
    title: 'Hostel stay agreement',
    issuedAt: '2026-12-09T05:00:00.000Z',
    acceptedAt: i === 0 && first === 'ACCEPTED' ? '2026-12-10T05:00:00.000Z' : null,
    supersededAt: i === 0 ? null : '2026-12-09T05:00:00.000Z',
    current: i === 0,
  })),
});
const notices = (items: unknown[]) => ({ data: { bookings: [], items } });

/** The nine scenarios of the approved Phase 2 prototype. */
const SCENARIOS: Record<string, Ov> = {
  paid: { '/me/stay': stay({ current: cur() }) },
  open: { '/me/stay': stay({ current: cur({ expectedCheckOutDate: null }) }) },
  move: {
    '/me/stay': stay({
      current: cur({
        upcomingRent: [
          { effectiveMonth: '2027-03', amount: '9000.00' },
          { effectiveMonth: '2027-09', amount: '9500.00' },
        ],
      }),
      upcoming: [up()],
    }),
  },
  upc2: {
    '/me/stay': stay({
      status: 'UPCOMING',
      upcoming: [
        up({ stage: 'ADMISSION_PENDING' }),
        up({
          hostelName: 'Example Hostel Co (Annexe)',
          roomNumber: '12',
          bedNumber: 'A1',
          startDate: '2027-03-01',
          endDate: '2027-08-31',
          stage: 'START_DATE_PASSED',
        }),
      ],
    }),
    '/me/agreements': agr(2),
  },
  prev: {
    '/me/stay': stay({
      status: 'COMPLETED',
      lastStay: { checkedOutAt: '2026-12-31T10:30:00.000Z' },
    }),
  },
  review: { '/me/stay': stay({ status: 'UNDER_REVIEW' }) },
  none: { '/me/stay': stay({ status: 'NONE' }), '/me/agreements': { data: [] } },
  mnotice: {
    '/me/stay': stay({ current: cur() }),
    '/me/agreements': agr(3),
    '/me/vacating-notices': notices([
      notice('a', 'PENDING'),
      notice('b', 'APPROVED', {
        hostelName: 'Example Hostel Co (Annexe)',
        intendedDepartureDate: '2027-02-28',
        remainingDays: 58,
      }),
      notice('c', 'WITHDRAWN'),
    ]),
  },
  unk: {
    '/me/stay': stay({
      current: cur({
        monthlyRent: null,
        upcomingRent: [
          { effectiveMonth: 'bad', amount: '9000.00' },
          { effectiveMonth: '2027-09', amount: '' },
        ],
      }),
    }),
  },
};
const WIDTHS = [320, 360, 390, 430, 768, 1440];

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
const text = (page: Page) => page.$eval('#main', (el) => (el as HTMLElement).innerText);
async function stayAt(scenario: string, width = 390, zoom = false) {
  api.behavior.overrides = SCENARIOS[scenario];
  return openAt('/stay', width, zoom);
}

test('the page is called Stay, matching the navigation', { skip }, async () => {
  const { page, close } = await stayAt('paid');
  try {
    assert.equal(await page.$eval('#page-title', (el) => el.textContent), 'Stay');
    assert.equal(await page.title().then((t) => /Stay/.test(t)), true);
  } finally {
    await close();
  }
});

test(
  'current stay: hostel name leads, Room and Bed are separate fields, rent schedule is kept',
  { skip },
  async () => {
    const { page, close } = await stayAt('move');
    try {
      const r = await page.evaluate(() => {
        const card = document.querySelector('[aria-labelledby="current-host"]') as HTMLElement;
        const host = card.querySelector('h3')?.textContent;
        const fields = [...card.querySelectorAll('.rp-fields__item')].map((f) => f.textContent);
        const rows = [...card.querySelectorAll('.rp-deflist__row')].map((x) =>
          (x as HTMLElement).innerText.replace(/\s+/g, ' '),
        );
        const up = document.querySelector('[aria-labelledby="upcoming-host-0"] h3')?.textContent;
        const sameStyle =
          getComputedStyle(card.querySelector('h3') as Element).fontSize ===
          getComputedStyle(
            document.querySelector('[aria-labelledby="upcoming-host-0"] h3') as Element,
          ).fontSize;
        return { host, fields, rows, up, sameStyle };
      });
      assert.equal(r.host, 'Example Hostel Co');
      assert.equal(r.up, 'Example Hostel Co');
      assert.equal(
        r.sameStyle,
        true,
        'hostel heading looks the same on current and upcoming cards',
      );
      assert.deepEqual(r.fields, ['Room204', 'BedB2']);
      for (const row of [
        'Stay started 1 Jun 2026',
        'Expected end 31 May 2027',
        'Monthly rent ₹8,500.00',
        'Rent from March 2027 ₹9,000.00',
        'Rent from September 2027 ₹9,500.00',
        'Status Active',
      ])
        assert.ok(r.rows.includes(row), `${row} in ${JSON.stringify(r.rows)}`);
    } finally {
      await close();
    }
  },
);

test(
  'Open-ended only for a confirmed null date; a missing or unreadable date stays a dash',
  { skip },
  async () => {
    let { page, close } = await stayAt('open');
    try {
      assert.match(await text(page), /Expected end\s+Open-ended/);
    } finally {
      await close();
    }
    api.behavior.overrides = {
      '/me/stay': stay({
        current: (() => {
          const c = cur();
          delete (c as Record<string, unknown>).expectedCheckOutDate;
          return c;
        })(),
      }),
    };
    ({ page, close } = await openAt('/stay'));
    try {
      const t = await text(page);
      assert.match(t, /Expected end\s+—/);
      assert.doesNotMatch(t, /Open-ended/);
    } finally {
      await close();
    }
    api.behavior.overrides = {
      '/me/stay': stay({ current: cur({ expectedCheckOutDate: 'garbage' }) }),
    };
    ({ page, close } = await openAt('/stay'));
    try {
      const t = await text(page);
      assert.match(t, /Expected end\s+—/);
      assert.doesNotMatch(t, /Open-ended|Invalid/);
    } finally {
      await close();
    }
  },
);

test(
  'upcoming stays keep every server stage; the progress list is labelled and marks the current step',
  { skip },
  async () => {
    const stages: Array<[string, number | null]> = [
      ['BOOKED', 0],
      ['ADMISSION_PENDING', 1],
      ['ADMITTED_AWAITING_CHECK_IN', 2],
      ['START_DATE_PASSED', null],
    ];
    for (const [stage, index] of stages) {
      api.behavior.overrides = {
        '/me/stay': stay({ status: 'UPCOMING', upcoming: [up({ stage })] }),
      };
      const { page, close } = await openAt('/stay');
      try {
        const r = await page.evaluate(() => ({
          label: document.querySelector('ol.rp-steps')?.getAttribute('aria-label') ?? null,
          now: [...document.querySelectorAll('ol.rp-steps li')].findIndex(
            (li) => li.getAttribute('aria-current') === 'step',
          ),
          done: document.querySelectorAll('ol.rp-steps li.is-done').length,
          count: document.querySelectorAll('ol.rp-steps li').length,
          note: document.querySelector('#main .rp-banner')?.textContent ?? null,
        }));
        if (index === null) {
          assert.equal(r.count, 0, 'START_DATE_PASSED is not drawn as a step');
          assert.match(r.note ?? '', /Start date passed, awaiting check-in/);
        } else {
          assert.equal(r.label, 'Check-in progress');
          assert.equal(r.count, 3);
          assert.equal(r.now, index, stage);
          assert.equal(r.done, index);
          assert.match(await text(page), new RegExp(`step ${index + 1} of 3`));
        }
      } finally {
        await close();
      }
    }
    // A stage this app does not know is shown as words, never as a guessed step.
    api.behavior.overrides = {
      '/me/stay': stay({ status: 'UPCOMING', upcoming: [up({ stage: 'SOMETHING_NEW' })] }),
    };
    const { page, close } = await openAt('/stay');
    try {
      assert.equal(await page.$$eval('ol.rp-steps', (e) => e.length), 0);
      assert.match(await text(page), /Something new/);
    } finally {
      await close();
    }
  },
);

test(
  'multiple upcoming stays, open-ended end, previous stay, under review and empty states',
  { skip },
  async () => {
    let { page, close } = await stayAt('upc2');
    try {
      const t = await text(page);
      assert.match(t, /Upcoming stays/);
      assert.equal(await page.$$eval('[aria-labelledby^="upcoming-host-"]', (e) => e.length), 2);
      assert.match(t, /Ends\s+Open-ended/);
      assert.match(t, /Ends\s+31 Aug 2027/);
      assert.match(t, /Example Hostel Co \(Annexe\)/);
    } finally {
      await close();
    }
    ({ page, close } = await stayAt('prev'));
    try {
      const t = await text(page);
      assert.match(t, /Previous stay/);
      assert.match(t, /Checked out\s+31 Dec 2026/);
      assert.doesNotMatch(t, /Current stay|Upcoming/);
    } finally {
      await close();
    }
    ({ page, close } = await stayAt('review'));
    try {
      assert.match(await text(page), /Your stay is under review/);
    } finally {
      await close();
    }
    ({ page, close } = await stayAt('none'));
    try {
      assert.match(await text(page), /No stay on record yet/);
    } finally {
      await close();
    }
  },
);

test(
  'Agreement and notices form a separate account-level section; notices are never tied to a stay card',
  { skip },
  async () => {
    const { page, close } = await stayAt('mnotice');
    try {
      const r = await page.evaluate(() => {
        const sec = document.querySelector('[aria-labelledby="account-title"]') as HTMLElement;
        const stayCards = [
          ...document.querySelectorAll(
            '[aria-labelledby="current-host"], [aria-labelledby^="upcoming-host-"]',
          ),
        ];
        return {
          heading: sec.querySelector('h2')?.textContent,
          note: sec.innerText,
          links: [...sec.querySelectorAll('a.rp-linkcard')].map((a) => [
            a.getAttribute('href'),
            (a as HTMLElement).innerText.replace(/\s+/g, ' '),
          ]),
          outside:
            stayCards.some((c) => sec.contains(c)) ||
            stayCards.some((c) => /notice|agreement/i.test((c as HTMLElement).innerText)),
        };
      });
      assert.equal(r.heading, 'Agreement and notices');
      assert.match(r.note, /belong to your account as a whole, not to one stay/);
      assert.equal(r.outside, false);
      const [agreement, notice] = r.links;
      assert.equal(agreement?.[0], '#/agreement');
      assert.match(String(agreement?.[1]), /3 versions/);
      assert.match(String(agreement?.[1]), /Accepted/);
      assert.equal(notice?.[0], '#/vacating-notice');
      assert.match(
        String(notice?.[1]),
        /Example Hostel Co · leaving 31 Jan 2027 · 12 days remaining/,
      );
      assert.match(
        String(notice?.[1]),
        /Example Hostel Co \(Annexe\) · leaving 28 Feb 2027 · 58 days remaining/,
      );
      assert.match(String(notice?.[1]), /2 open notices/);
      assert.doesNotMatch(String(notice?.[1]), /Withdrawn/);
    } finally {
      await close();
    }
  },
);

test(
  'at most three open notices get a line; the rest are counted, and closed-only reads "No open notices"',
  { skip },
  async () => {
    api.behavior.overrides = {
      '/me/stay': stay({ current: cur() }),
      '/me/vacating-notices': notices(
        [1, 2, 3, 4, 5].map((i) => notice(`n${i}`, 'PENDING', { hostelName: `Hostel ${i}` })),
      ),
    };
    let { page, close } = await openAt('/stay');
    try {
      const t = await text(page);
      assert.match(t, /5 open notices/);
      assert.match(t, /Hostel 3 · leaving/);
      assert.doesNotMatch(t, /Hostel 4 · leaving/);
      assert.match(t, /\+2 more/);
    } finally {
      await close();
    }
    api.behavior.overrides = {
      '/me/stay': stay({ current: cur() }),
      '/me/vacating-notices': notices([notice('a', 'COMPLETED'), notice('b', 'WITHDRAWN')]),
    };
    ({ page, close } = await openAt('/stay'));
    try {
      assert.match(await text(page), /No open notices/);
    } finally {
      await close();
    }
    api.behavior.overrides = {
      '/me/stay': stay({ current: cur() }),
      '/me/vacating-notices': notices([]),
      '/me/agreements': { data: [] },
    };
    ({ page, close } = await openAt('/stay'));
    try {
      const t = await text(page);
      assert.match(t, /None submitted/);
      assert.match(t, /None yet/);
    } finally {
      await close();
    }
  },
);

test('unknown and malformed values are shown safely, on Stay and on Home', { skip }, async () => {
  const { page, close } = await stayAt('unk');
  try {
    const t = await text(page);
    assert.match(t, /Monthly rent\s+—/);
    assert.match(t, /Scheduled rent change\s+₹9,000\.00/);
    assert.match(t, /Rent from September 2027\s+—/);
    assert.doesNotMatch(t, /Invalid Date|NaN|undefined|₹0\.00/);
  } finally {
    await close();
  }
  api.behavior.overrides = SCENARIOS.unk as Ov;
  const home = await openAt('/');
  try {
    const t = await text(home.page);
    assert.match(t, /Scheduled rent change/);
    assert.doesNotMatch(t, /Invalid Date/);
  } finally {
    await home.close();
  }
});

test(
  'each part loads and fails on its own: the stay never hides the account section, and the reverse',
  { skip },
  async () => {
    api.behavior.overrides = { ...SCENARIOS.paid, '/me/agreements': { status: 500 } };
    let { page, close } = await openAt('/stay');
    try {
      const t = await text(page);
      assert.match(t, /Example Hostel Co/);
      assert.match(t, /Agreement: not available right now/);
      assert.match(t, /Vacating notice\s+(?:[\s\S]*)None submitted/);
      assert.ok(await page.$('#main .rp-linkbtn'), 'retry button');
    } finally {
      await close();
    }
    api.behavior.overrides = { ...SCENARIOS.paid, '/me/vacating-notices': { status: 500 } };
    ({ page, close } = await openAt('/stay'));
    try {
      const t = await text(page);
      assert.match(t, /Vacating notice: not available right now/);
      assert.match(t, /Accepted/);
    } finally {
      await close();
    }
    api.behavior.overrides = { '/me/stay': { status: 500 } };
    ({ page, close } = await openAt('/stay'));
    try {
      const t = await text(page);
      assert.match(t, /Try again/i);
      assert.match(t, /Agreement and notices/);
      assert.ok(await page.$('a.rp-linkcard[href="#/agreement"]'));
    } finally {
      await close();
    }
  },
);

test('loading states: skeletons show while each request is pending', { skip }, async () => {
  api.behavior.overrides = SCENARIOS.paid as Ov;
  api.behavior.delays = { '/me/stay': 1500, '/me/agreements': 1500, '/me/vacating-notices': 1500 };
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  try {
    await page.evaluateOnNewDocument(() => {
      (window as unknown as { __name: (f: unknown) => unknown }).__name = (f) => f;
    });
    await page.setViewport({ width: 390, height: 800, hasTouch: true });
    await page.setCookie({ name: 'nook_resident_session', value: 'fake', url: api.url });
    await page.goto(`${api.url}/#/stay`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('h1#page-title');
    const loading = await page.$$eval(
      '#main [aria-busy="true"], #main .rp-skeleton',
      (e) => e.length,
    );
    assert.ok(loading >= 1, 'a skeleton is shown while loading');
    assert.match(await text(page), /Agreement and notices/);
    await page.waitForFunction(
      () => document.querySelector('a.rp-linkcard[href="#/vacating-notice"]'),
      { timeout: 8000 },
    );
    assert.match(await text(page), /Example Hostel Co/);
  } finally {
    await ctx.close();
  }
});

test(
  'routes still work: Stay stays highlighted on Agreement and Notice pages, with the approved back links',
  { skip },
  async () => {
    api.behavior.overrides = SCENARIOS.paid as Ov;
    for (const hash of [
      '/agreement',
      '/vacating-notice',
      '/deposits',
      '/stay',
      '/rent',
      '/profile',
      '/',
    ]) {
      const { page, close } = await openAt(hash);
      try {
        assert.ok(await page.$('h1#page-title'), hash);
        assert.doesNotMatch(await text(page), /Page not found|Something went wrong/i, hash);
      } finally {
        await close();
      }
    }
    let { page, close } = await openAt('/vacating-notice');
    try {
      const current = await page.$eval('.rp-bottomnav [aria-current="page"]', (a) =>
        a.textContent?.trim(),
      );
      assert.equal(current, 'Stay');
      const links = await page.$$eval('#main .rp-linkrow a', (a) =>
        a.map((x) => [x.textContent?.trim(), x.getAttribute('href')]),
      );
      assert.deepEqual(links, [
        ['Back to Stay', '#/stay'],
        ['Security deposit', '#/deposits'],
      ]);
    } finally {
      await close();
    }
    ({ page, close } = await openAt('/stay'));
    try {
      await page.click('a.rp-linkcard[href="#/agreement"]');
      await page.waitForFunction(() => location.hash === '#/agreement');
      await page.waitForFunction(
        () => document.querySelector('#page-title')?.textContent === 'Agreement',
      );
      assert.equal(
        await page.$eval('.rp-bottomnav [aria-current="page"]', (a) => a.textContent?.trim()),
        'Stay',
      );
      assert.equal(
        await page.$eval('#main a.rp-link', (a) => a.textContent?.trim()),
        'Back to Stay',
      );
      await page.click('#main a.rp-link');
      await page.waitForFunction(() => location.hash === '#/stay');
    } finally {
      await close();
    }
  },
);

test(
  'keyboard: the cards are reached in reading order and show a visible focus ring',
  { skip },
  async () => {
    const { page, close } = await stayAt('mnotice', 390);
    try {
      const seen: Array<{ href: string | null; outline: string }> = [];
      for (let i = 0; i < 20; i++) {
        await page.keyboard.press('Tab');
        const r = await page.evaluate(() => {
          const e = document.activeElement as HTMLElement | null;
          const cs = e ? getComputedStyle(e) : null;
          return {
            cls: e?.className ?? '',
            href: e?.getAttribute('href') ?? null,
            outline: cs ? `${cs.outlineStyle} ${cs.outlineWidth}` : '',
          };
        });
        if (String(r.cls).includes('rp-linkcard')) seen.push({ href: r.href, outline: r.outline });
        if (seen.length === 2) break;
      }
      assert.deepEqual(
        seen.map((s) => s.href),
        ['#/agreement', '#/vacating-notice'],
      );
      for (const s of seen) assert.match(s.outline, /^solid [1-9]/, 'visible outline on focus');
    } finally {
      await close();
    }
  },
);

for (const scenario of Object.keys(SCENARIOS)) {
  test(
    `layout: ${scenario} at 320/360/390/430/768/1440, normal and 200% text`,
    { skip },
    async () => {
      for (const zoom of [false, true]) {
        for (const width of WIDTHS) {
          const { page, close } = await stayAt(scenario, width, zoom);
          try {
            const r = await page.evaluate(() => {
              const main = document.querySelector('#main') as HTMLElement;
              const small = [...main.querySelectorAll('a[href],button')]
                .filter((e) => !e.closest('.rp-visually-hidden'))
                .map((e) => ({
                  r: e.getBoundingClientRect(),
                  t: (e.textContent ?? '').trim().slice(0, 30),
                }))
                .filter(
                  (x) => x.r.width > 0 && x.r.height > 0 && (x.r.height < 43.5 || x.r.width < 43.5),
                )
                .map((x) => `${x.t} ${Math.round(x.r.width)}x${Math.round(x.r.height)}`);
              const wide = [...document.querySelectorAll('#main *')].filter(
                (e) => e.getBoundingClientRect().right > innerWidth + 1,
              ).length;
              return {
                overflow: document.documentElement.scrollWidth > innerWidth + 1,
                wide,
                small,
                bad: /Invalid Date|NaN|undefined/.test(main.innerText),
              };
            });
            const where = `${scenario} @${width}${zoom ? ' 200%' : ''}`;
            assert.equal(
              r.overflow,
              false,
              `${where}: no horizontal scroll ${JSON.stringify(r.culprits)}`,
            );
            assert.equal(r.wide, 0, `${where}: nothing past the edge`);
            assert.deepEqual(r.small, [], `${where}: 44px targets`);
            assert.equal(r.bad, false, `${where}: no broken values`);
          } finally {
            await close();
          }
        }
      }
    },
  );
}
