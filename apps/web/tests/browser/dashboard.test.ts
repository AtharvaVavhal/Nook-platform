// The dashboard and the pending-setup drill-down on the production bundle with a synthetic API.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Browser, Page } from 'puppeteer-core';
import { buildProduction, findChrome, launch, serve } from '../helpers/browser';
import {
  dashboardApi,
  HILL,
  LAKE,
  PENDING,
  world,
  type World,
} from '../helpers/dashboard-fixtures';

const chrome = findChrome();
let state: World = world();
let browser: Browser;
let server: Awaited<ReturnType<typeof serve>>;

before(async () => {
  if (!chrome) return;
  server = await serve(
    buildProduction(),
    dashboardApi(() => state),
  );
  browser = await launch(chrome);
});
after(async () => {
  await browser?.close();
  await server?.close();
});
beforeEach(() => {
  state = world();
});

async function open(hash: string, width = 1440, height = 900) {
  server.calls.length = 0;
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.setViewport({ width, height });
  await page.goto(server.url + hash, { waitUntil: 'networkidle0' });
  return { page, errors };
}
const main = (page: Page) => page.$eval('#main', (el) => (el as HTMLElement).innerText);
/** The dashboard alone: the inventory and admission blocks below it are not part of it. */
const dash = (page: Page) => page.$eval('#overview', (el) => (el as HTMLElement).innerText);
const cardText = (page: Page, key: string) =>
  page.$eval(`[data-card="${key}"]`, (el) => (el as HTMLElement).innerText.replace(/\s+/g, ' '));
const browserTest = (name: string, run: () => Promise<void>) => test(name, { skip: !chrome }, run);
const SETUP_WORDS = /financial setup|pending financial|set up|coverage|Partial/i;

browserTest('owner, partial setup: five cards, attention list and departures', async () => {
  const { page, errors } = await open(`#overview/${LAKE}`);
  assert.equal(await page.$$eval('.dash-kpis li', (all) => all.length), 5);
  assert.match(await cardText(page, 'occupancy'), /83% 10 of 12 beds/);
  assert.match(
    await cardText(page, 'beds'),
    /Bookable beds 1 1 vacant now · 1 reserved · 1 out of service/,
  );
  assert.match(await cardText(page, 'money'), /Financial setup 6 \/ 10/);
  assert.match(
    await cardText(page, 'outstanding'),
    /₹77,500\.00 ₹32,000\.00 overdue · partial \(6\/10/,
  );
  assert.match(await cardText(page, 'departures'), /Upcoming departures 2 Next on/);
  assert.deepEqual(
    await page.$$eval('[data-attention]', (all) =>
      all.map((el) => el.getAttribute('data-attention')),
    ),
    ['setup', 'overdue', 'notices', 'admissions', 'service'],
  );
  const text = await dash(page);
  assert.match(
    text,
    /6 of 10 residents are set up\.\s+4 residents have pending financial setup for their current stay\./,
  );
  assert.match(
    text,
    /Month unpaid[\s\S]*₹17,500\.00[\s\S]*Outstanding \(all months\)[\s\S]*₹77,500\.00/,
  );
  assert.match(
    text,
    /Kabir Shah[\s\S]*Approved[\s\S]*Change requested[\s\S]*Meera Iyer[\s\S]*Waived/,
  );
  assert.match(text, /Vikram Nair: short notice/);
  for (const kept of [
    'Recent payments',
    'Recent activity',
    'Recent booking activity',
    'Past end date',
    'Bookings ending soon',
  ])
    assert.ok(text.includes(kept), kept);
  assert.deepEqual(errors, []);
  await page.close();
});

browserTest('manager: no setup information anywhere and no setup request', async () => {
  state.role = 'PROPERTY_MANAGER';
  for (const stage of ['pending', 'partial', 'full'] as const) {
    state.stage = stage;
    const { page } = await open(`#overview/${LAKE}`);
    assert.doesNotMatch(await dash(page), SETUP_WORDS, stage);
    assert.equal(await page.$('a[href*="finance/setup"]'), null, stage);
    assert.match(await cardText(page, 'money'), /Collected ·/);
    await page.close();
  }
  const typed = await open(`#finance/setup/pending/${LAKE}`);
  assert.match(await main(typed.page), /Only the owner can view and manage financial setup/);
  for (const resident of PENDING)
    assert.ok(!(await main(typed.page)).includes(resident.residentName));
  assert.ok(!server.calls.some((c) => c.path.startsWith('/residents/financial-setup')));
  await typed.page.close();
});

browserTest('each money state is worded on the cards', async () => {
  const expected = {
    pending: [/0 \/ 10/, /Setup pending/],
    'no-invoices': [/6 \/ 10/, /No invoices yet/],
    outstanding: [/6 \/ 10/, /₹77,500\.00 Nothing overdue/],
    full: [/Collected · \w+ \d{4} ₹62,500\.00/, /₹32,000\.00 overdue$/],
    paid: [/6 \/ 10/, /₹0\.00 All issued invoices paid · partial/],
    quiet: [/Collected/, /₹0\.00 All issued invoices paid$/],
  } as const;
  for (const [stage, [money, outstanding]] of Object.entries(expected)) {
    state.stage = stage as World['stage'];
    const { page } = await open(`#overview/${LAKE}`);
    assert.match(await cardText(page, 'money'), money, stage);
    assert.match(await cardText(page, 'outstanding'), outstanding, stage);
    if (stage === 'pending' || stage === 'no-invoices') {
      assert.doesNotMatch(await cardText(page, 'outstanding'), /₹|paid/, stage);
    }
    await page.close();
  }
});

browserTest('nothing wrong: the attention list says so', async () => {
  state.stage = 'quiet';
  const { page } = await open(`#overview/${LAKE}`);
  assert.match(await dash(page), /Nothing needs your attention for this property\./);
  assert.match(await cardText(page, 'departures'), /0 None in the next 30 days/);
  await page.close();
});

browserTest(
  'figures missing from the answer read as unavailable, not zero or all clear',
  async () => {
    state.broken = 'money';
    const { page, errors } = await open(`#overview/${LAKE}`);
    assert.match(await cardText(page, 'outstanding'), /Unavailable/);
    // Setup counts have their own source, so they are still known.
    assert.match(await cardText(page, 'money'), /6 \/ 10/);
    const attention = await page.$eval('.dash-attention', (el) => (el as HTMLElement).innerText);
    assert.match(attention, /Could not check overdue invoices/);
    assert.doesNotMatch(await cardText(page, 'outstanding'), /₹/);
    assert.deepEqual(errors, []);
    await page.close();
  },
);

browserTest('a failed dashboard request shows an error and no figures', async () => {
  state.broken = 'page';
  const { page } = await open(`#overview/${LAKE}`);
  assert.equal(await page.$('.dash-kpis'), null);
  assert.match(await dash(page), /Try again|Retry/);
  assert.doesNotMatch(await dash(page), /₹/);
  await page.close();
});

browserTest(
  'owner drill-down: from the dashboard to the pending residents of that property',
  async () => {
    const { page, errors } = await open(`#overview/${LAKE}`);
    await page.locator('[data-attention="setup"] a').click();
    await page.waitForSelector('.res-setup tbody tr');
    await page.waitForNetworkIdle();
    assert.ok(page.url().endsWith(`#finance/setup/pending/${LAKE}`));
    const call = setupCalls().find((c) => c.path.includes('limit=20'))!;
    assert.match(call.path, /setupStatus=PENDING/);
    assert.ok(call.path.includes(`propertyId=${LAKE}`));
    const text = await main(page);
    assert.match(text, /6 of 10 residents are set up\.\s+4 residents have pending financial setup/);
    assert.equal(await page.$$eval('.res-setup tbody tr', (rows) => rows.length), 4);
    for (const resident of PENDING) {
      const row = await page.$$eval(
        '.res-setup tbody tr',
        (rows, name) => rows.map((r) => r.textContent ?? '').find((t) => t.includes(name)),
        resident.residentName,
      );
      for (const part of [
        resident.propertyName,
        resident.roomLabel,
        resident.bedLabel,
        'Pending',
        'Complete setup',
      ])
        assert.ok(row?.includes(part), `${resident.residentName}: ${part}`);
    }
    // Nothing about deposits or earlier dues is claimed, and no amount is shown.
    const table = await page.$eval('.res-setup', (el) => el.textContent ?? '');
    assert.doesNotMatch(table, /deposit|dues|₹/i);
    const href = await page.$eval('.res-setup tbody a', (a) => a.getAttribute('href'));
    assert.equal(href, `#bookings/${PENDING[0]!.bookingId}`);
    assert.ok(server.calls.every((c) => c.method === 'GET'));
    assert.deepEqual(errors, []);
    await page.close();
  },
);

browserTest('a failed setup request offers a retry and lists nobody', async () => {
  state.broken = 'setup';
  const { page } = await open(`#finance/setup/pending/${LAKE}`);
  assert.match(await main(page), /Try again|Retry/);
  assert.equal(await page.$('.res-setup'), null);
  await page.close();
});

browserTest('switching property changes every card', async () => {
  const { page } = await open(`#overview/${LAKE}`);
  await page.select('.dash-controls select', HILL);
  await page.waitForFunction(() => document.body.innerText.includes('has no rooms or beds yet'));
  await page.waitForNetworkIdle();
  assert.match(await cardText(page, 'occupancy'), /0% 0 of 0 beds/);
  assert.match(await cardText(page, 'outstanding'), /No invoices yet/);
  // The picker still lists both properties; everything below it is about the chosen one.
  const below = await page.$$eval('.dash-kpis, .dash-attention, .dash-grid', (all) =>
    all.map((el) => el.textContent).join(' '),
  );
  assert.doesNotMatch(below, /Lakeview|77,500|Kabir/);
  await page.close();
});

/** Browser zoom shrinks the CSS viewport: 200% of 1440×900 is 720×450. */
const SIZES = [
  [320, 720],
  [360, 780],
  [390, 844],
  [430, 932],
  [768, 1024],
  [1440, 900],
  [720, 450],
] as const;

/** Everything on the dashboard or setup screen that is clipped, off screen or a too-small target. */
const layoutProblems = (page: Page, phone: boolean) =>
  page.evaluate((isPhone) => {
    const root = document.querySelector('#overview') ?? document.querySelector('.fin')!;
    const problems: string[] = [];
    const width = document.documentElement.clientWidth;
    if (document.documentElement.scrollWidth > width) problems.push('page scrolls sideways');
    for (const el of root.querySelectorAll<HTMLElement>(
      'strong, span, a, button, td, th, dd, small',
    )) {
      const box = el.getBoundingClientRect();
      if (box.width <= 1 || el.closest('.sr-only, thead')) continue;
      const scroller = el.closest('.fin-table-wrap, .fin-tabs');
      if (!scroller && box.right > width + 1) problems.push(`off screen: ${el.textContent}`);
      if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow !== 'visible')
        problems.push(`clipped: ${el.textContent}`);
    }
    for (const card of root.querySelectorAll<HTMLElement>('.dash-kpi, .fin-stat'))
      if (card.scrollWidth > card.clientWidth + 1) problems.push(`overflows: ${card.textContent}`);
    for (const el of root.querySelectorAll<HTMLElement>('.fin-stat strong, .dash-kpi strong')) {
      if (el.classList.contains('dash-kpi-words')) continue;
      const line = parseFloat(getComputedStyle(el).fontSize);
      if (el.getBoundingClientRect().height > line * 1.8)
        problems.push(`broken: ${el.textContent}`);
      if (el.scrollWidth > el.parentElement!.clientWidth + 1)
        problems.push(`wider than its card: ${el.textContent}`);
    }
    if (isPhone)
      for (const el of root.querySelectorAll<HTMLElement>('a, button, select, input, summary')) {
        const box = el.getBoundingClientRect();
        if (box.width > 1 && (box.height < 43.5 || box.width < 43.5))
          problems.push(
            `small target ${Math.round(box.width)}x${Math.round(box.height)}: ${el.textContent}`,
          );
      }
    return problems;
  }, phone);

browserTest(
  'no sideways scroll, clipping or small target at any width, with long amounts',
  async () => {
    state.longAmounts = true;
    for (const [width, height] of SIZES)
      for (const hash of [`#overview/${LAKE}`, `#finance/setup/pending/${LAKE}`]) {
        const { page } = await open(hash, width, height);
        assert.deepEqual(await layoutProblems(page, width <= 430), [], `${width}px ${hash}`);
        await page.close();
      }
  },
);

/** Rupee amounts that wrapped onto a second line anywhere inside the page body. */
const splitAmounts = (page: Page) =>
  page.evaluate(() => {
    const out: string[] = [];
    const walker = document.createTreeWalker(
      document.querySelector('#main')!,
      NodeFilter.SHOW_TEXT,
    );
    for (let node = walker.nextNode(); node; node = walker.nextNode())
      for (const match of node.textContent!.matchAll(/₹[\d,]+(\.\d+)?/g)) {
        const range = document.createRange();
        range.setStart(node, match.index);
        range.setEnd(node, match.index + match[0].length);
        const lines = new Set(
          [...range.getClientRects()].filter((r) => r.width > 0).map((r) => Math.round(r.top)),
        );
        if (lines.size > 1) out.push(match[0]);
      }
    return out;
  });

browserTest('text at 200% stays readable', async () => {
  state.longAmounts = true;
  // Fallback fonts differ by machine, so it is also run in Verdana, which is wider than the default on any of them.
  // The six widths. The last size in SIZES is itself a zoomed viewport, so text is not doubled on top of it.
  for (const font of [null, 'Verdana, sans-serif'])
    for (const [width, height] of SIZES.slice(0, 6))
      for (const hash of [`#overview/${LAKE}`, `#finance/setup/pending/${LAKE}`]) {
        const { page } = await open(hash, width, height);
        if (font) await page.addStyleTag({ content: `* { font-family: ${font} !important; }` });
        // Sizes are in pixels, so a text-size setting is simulated by doubling every computed size.
        await page.evaluate(() => {
          // Figures size themselves from these variables, so they are enlarged the same way.
          const root = document.querySelector<HTMLElement>('#main')!;
          root.querySelectorAll<HTMLElement>('.dash-kpi, .fin-stat').forEach((card) => {
            card.style.setProperty('--kpi-size', '52px');
            card.style.setProperty('--stat-size', '44px');
          });
          const all = [...document.querySelectorAll<HTMLElement>('#main *')].filter(
            (el) =>
              !el.matches('.fin-stat strong, .dash-kpi strong:not(.dash-kpi-words), .dash-amount'),
          );
          const sizes = all.map((el) => parseFloat(getComputedStyle(el).fontSize));
          all.forEach((el, n) => (el.style.fontSize = `${sizes[n]! * 2}px`));
        });
        assert.deepEqual(await layoutProblems(page, false), [], `${width}px ${hash}`);
        assert.deepEqual(await splitAmounts(page), [], `${width}px ${hash}`);
        await page.close();
      }
});

browserTest('every dashboard control is reachable by keyboard with visible focus', async () => {
  const { page } = await open(`#overview/${LAKE}`);
  const wanted = await page.$$eval(
    '#overview a[href], #overview button:not([disabled]), #overview select, #overview summary',
    (all) => all.map((el, n) => ((el as HTMLElement).dataset.k = String(n))),
  );
  const seen = new Set<string>();
  for (let i = 0; i < 80 && seen.size < wanted.length; i++) {
    await page.keyboard.press('Tab');
    const focus = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement;
      const style = getComputedStyle(el);
      return {
        key: el.dataset.k,
        ring: style.outlineStyle !== 'none' || style.boxShadow !== 'none',
        label: el.textContent,
      };
    });
    if (focus.key !== undefined) {
      seen.add(focus.key);
      assert.ok(focus.ring, `no visible focus: ${focus.label}`);
    }
  }
  assert.equal(seen.size, wanted.length);
  await page.close();
});

browserTest(
  'keyboard: a card jumps to its panel and keeps the property; a link opens the drill-down',
  async () => {
    const { page } = await open(`#overview/${LAKE}`);
    await page.focus('[data-card="departures"] button');
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'dash-departures');
    assert.ok(page.url().endsWith(`#overview/${LAKE}`));
    await page.focus('[data-card="money"] a');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.res-setup tbody tr');
    await page.close();
  },
);

const setupCalls = () =>
  server.calls.filter((c) => c.path.startsWith('/residents/financial-setup'));

browserTest(
  'the setup count is the list\u2019s own, even when the dashboard answer differs',
  async () => {
    // As with an inconsistent bed history: the dashboard counts one stay fewer than the list.
    state.dashboardCoverage = { eligible: 9, completed: 6, pending: 3 };
    state.review = 1;
    const { page } = await open(`#overview/${LAKE}`);
    assert.match(await cardText(page, 'money'), /6 \/ 10/);
    assert.match(await dash(page), /4 residents have pending[\s\S]*View 4 residents/);
    assert.doesNotMatch(await dash(page), /3 residents|of 9 residents/);
    assert.match(await dash(page), /1 stay needs a bed history review/);
    assert.ok(setupCalls().every((c) => c.path.includes(`propertyId=${LAKE}`)));
    await page.locator('[data-card="money"] a').click();
    await page.waitForSelector('.res-setup tbody tr');
    assert.equal(await page.$$eval('.res-setup tbody tr', (rows) => rows.length), 4);
    await page.close();
  },
);

browserTest(
  'setup counts that cannot be read are unavailable, never taken from elsewhere',
  async () => {
    state.broken = 'setup';
    const { page } = await open(`#overview/${LAKE}`);
    assert.match(await cardText(page, 'money'), /Financial setup Unavailable/);
    assert.match(await cardText(page, 'outstanding'), /setup coverage not checked/);
    assert.match(await dash(page), /Could not check financial setup/);
    assert.doesNotMatch(await dash(page), /View \d+ resident/);
    await page.close();
  },
);

browserTest(
  'the reporting period is a closed disclosure that opens from the keyboard',
  async () => {
    for (const [width, height] of [
      [390, 844],
      [1440, 900],
    ] as const) {
      const { page } = await open(`#overview/${LAKE}`, width, height);
      const open_ = () => page.$eval('.dash-period', (el) => (el as HTMLDetailsElement).open);
      assert.equal(await open_(), false);
      assert.match(await dash(page), /Reporting period: 30 days/);
      assert.doesNotMatch(await dash(page), /Money totals are not limited/);
      assert.ok((await page.$eval('.dash-period summary', (el) => el.clientHeight)) >= 44);
      await page.focus('.dash-period summary');
      await page.keyboard.press('Enter');
      assert.equal(await open_(), true);
      const text = await page.$eval('.dash-period', (el) => (el as HTMLElement).innerText);
      assert.match(text, /Looking ahead, .* to .*departures, arrivals and booking end dates/);
      assert.match(text, /Looking back, .* to .*new bookings\. Lists show the newest 10/);
      assert.match(text, /Money totals are not limited.*chosen month.*all months/);
      await page.keyboard.press('Space');
      assert.equal(await open_(), false);
      await page.close();
    }
  },
);

browserTest('bed figures are told apart, each as the server sent it', async () => {
  const { page } = await open(`#overview/${LAKE}`);
  const tiles = await page.$$eval('.dash-beds div', (all) =>
    all.map(
      (el) => `${el.querySelector('dt')!.textContent} ${el.querySelector('dd')!.textContent}`,
    ),
  );
  assert.deepEqual(tiles, ['Vacant now 1', 'Reserved 1', 'Bookable beds 1', 'Out of service 1']);
  await page.close();
});

browserTest('on a phone the summary cards start well inside the first screen', async () => {
  const { page } = await open(`#overview/${LAKE}`, 390, 844);
  const top = await page.$eval('.dash-kpis', (el) => el.getBoundingClientRect().top);
  assert.ok(top < 560, `cards start at ${top}px`);
  await page.close();
});

browserTest('every card and attention link leads to the same property\u2019s figure', async () => {
  for (const [card, panel] of [
    ['occupancy', 'dash-occupancy'],
    ['beds', 'dash-occupancy'],
    ['departures', 'dash-departures'],
  ] as const) {
    const { page } = await open(`#overview/${LAKE}`);
    await page.locator(`[data-card="${card}"] button`).click();
    assert.equal(await page.evaluate(() => document.activeElement?.id), panel, card);
    assert.ok(page.url().endsWith(`#overview/${LAKE}`), card);
    await page.close();
  }
  state.stage = 'full';
  const collected = await open(`#overview/${LAKE}`);
  await collected.page.locator('[data-card="money"] button').click();
  assert.equal(await collected.page.evaluate(() => document.activeElement?.id), 'dash-finance');
  assert.match(await dash(collected.page), /Collected \([^)]*\)\s+₹62,500\.00/);
  await collected.page.close();

  const owed = await open(`#overview/${LAKE}`);
  await owed.page.locator('[data-card="outstanding"] a').click();
  await owed.page.waitForFunction(() =>
    document.body.innerText.includes('Lakeview Residency only'),
  );
  await owed.page.waitForNetworkIdle();
  assert.ok(owed.page.url().endsWith(`#finance/outstanding/${LAKE}`));
  assert.match(await main(owed.page), /Outstanding \(all months\)\s+₹77,500\.00/);
  assert.ok(
    server.calls.some(
      (c) => c.path.startsWith('/finance/outstanding?') && c.path.includes(`propertyId=${LAKE}`),
    ),
  );
  await owed.page.close();

  state.stage = 'partial';
  const { page } = await open(`#overview/${LAKE}`);
  assert.deepEqual(
    await page.$$eval('[data-attention] a', (all) => all.map((a) => a.getAttribute('href'))),
    [
      `#finance/setup/pending/${LAKE}`,
      `#finance/outstanding/${LAKE}`,
      '#vacating-notices',
      '#admissions',
      `#properties/${LAKE}`,
    ],
  );
  // The two screens with no property filter say so in their link.
  assert.match(await dash(page), /All notices[\s\S]*All admissions/);
  await page.close();
});

browserTest(
  'a property with no billing opens its own pending list, not every property\u2019s',
  async () => {
    state.stage = 'pending';
    const { page } = await open(`#overview/${LAKE}`);
    assert.equal(
      await page.$eval('.money-empty a', (a) => a.getAttribute('href')),
      `#finance/setup/pending/${LAKE}`,
    );
    await page.close();
  },
);

browserTest('a manager makes no setup request from the dashboard', async () => {
  state.role = 'PROPERTY_MANAGER';
  for (const hash of [`#overview/${LAKE}`, `#finance/outstanding/${LAKE}`]) {
    const { page } = await open(hash);
    assert.equal(setupCalls().length, 0, hash);
    await page.close();
  }
});
