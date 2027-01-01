// Regression tests: a keyboard-focused control is never left behind the bottom navigation or the sticky header, at normal and
// at 200% text, forwards and backwards. Headless Chrome against a production build and the synthetic contract server.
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
  api.behavior.overrides = {};
  api.behavior.delays = {};
  api.agreement.status = 'ISSUED';
});

const ROUTES = [
  '/',
  '/stay',
  '/agreement',
  '/agreement/:first',
  '/vacating-notice',
  '/rent',
  '/payments',
  '/deposits',
  `/rent/invoice/${IDS.invoice}`,
  `/payments/receipt/${IDS.receipt}`,
  '/profile',
];
const SIZES: Array<[number, number]> = [
  [320, 568],
  [360, 640],
  [390, 844],
  [430, 932],
  [768, 1024],
  [1440, 900],
];
const settle = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
  );

async function open(hash: string, width: number, height: number, zoom: boolean, safeArea = 0) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.evaluateOnNewDocument(() => {
    (window as unknown as { __name: (f: unknown) => unknown }).__name = (f) => f;
  });
  await page.setViewport({ width, height, deviceScaleFactor: 1, hasTouch: width < 1024 });
  if (safeArea) {
    const cdp = await page.createCDPSession();
    await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { bottom: safeArea } });
  }
  await page.setCookie({ name: 'nook_resident_session', value: 'fake', url: api.url });
  const detail = hash === '/agreement/:first';
  await page.goto(`${api.url}/#${detail ? '/agreement' : hash}`, { waitUntil: 'networkidle0' });
  await page.waitForSelector('h1#page-title');
  if (detail) {
    const href = await page.$eval('#main a[href^="#/agreement/"]', (a) => a.getAttribute('href'));
    await page.goto(`${api.url}/${href}`, { waitUntil: 'networkidle0' });
    await page.reload({ waitUntil: 'networkidle0' });
    await page.waitForSelector('h1#page-title');
  }
  if (zoom)
    await page.evaluate(() => {
      document.documentElement.style.fontSize = '200%';
    });
  await settle(page);
  return { page, close: () => ctx.close() };
}

/** Tabs once and reports the focused element inside the page content (null when focus is elsewhere). */
async function step(page: Page, back: boolean) {
  if (back) await page.keyboard.down('Shift');
  await page.keyboard.press('Tab');
  if (back) await page.keyboard.up('Shift');
  await settle(page);
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    const main = document.querySelector('#main') as HTMLElement;
    if (!el || el === main || !main.contains(el)) return null;
    const all = [...main.querySelectorAll('*')];
    const box = el.getBoundingClientRect();
    const nav = document.querySelector('.rp-bottomnav') as HTMLElement;
    const bar = document.querySelector('.rp-topbar') as HTMLElement;
    return {
      index: all.indexOf(el),
      name: `${el.tagName} "${(el.textContent || el.getAttribute('aria-label') || el.id).trim().slice(0, 40)}"`,
      top: box.top,
      bottom: box.bottom,
      floor:
        getComputedStyle(nav).display === 'none' ? innerHeight : nav.getBoundingClientRect().top,
      ceiling: getComputedStyle(bar).position === 'sticky' ? bar.getBoundingClientRect().bottom : 0,
    };
  });
}

/** Every control in the content, once forwards from the top and once backwards from the navigation. */
async function walk(page: Page) {
  const hidden: string[] = [];
  const reached: Record<'forward' | 'backward', Set<number>> = {
    forward: new Set(),
    backward: new Set(),
  };
  for (const direction of ['forward', 'backward'] as const) {
    const back = direction === 'backward';
    // Backwards starts from a temporary stop after the whole page, so Shift+Tab enters the content from below.
    await page.evaluate((fromEnd) => {
      (document.activeElement as HTMLElement | null)?.blur();
      document.querySelector('#test-end')?.remove();
      if (fromEnd) {
        const end = document.body.appendChild(document.createElement('button'));
        end.id = 'test-end';
        end.style.cssText = 'position:fixed;top:0;left:0';
        end.focus({ preventScroll: true });
      }
      window.scrollTo(0, 0);
    }, back);
    for (let i = 0; i < 80; i++) {
      const at = await step(page, back);
      // Stop once focus has passed through the content and left it. A date input keeps focus for several presses.
      if (!at) {
        if (reached[direction].size) break;
        continue;
      }
      reached[direction].add(at.index);
      // A control that fits between the bars (with the 8px margin the scroll padding adds at each end) must be wholly clear.
      // A taller one, such as a long card at 200% text on a short phone, cannot be, so it has to fill nearly all that room.
      const room = at.floor - at.ceiling;
      const height = at.bottom - at.top;
      const shown = Math.min(at.bottom, at.floor) - Math.max(at.top, at.ceiling);
      const clear =
        height <= room - 16
          ? at.top >= at.ceiling - 0.5 && at.bottom <= at.floor + 0.5
          : shown >= 0.9 * room;
      if (!clear)
        hidden.push(
          `${direction}: ${at.name} ${Math.round(at.top)}-${Math.round(at.bottom)} outside ${Math.round(at.ceiling)}-${Math.round(at.floor)}`,
        );
    }
  }
  return { hidden, reached };
}

for (const zoom of [false, true]) {
  for (const [width, height] of SIZES) {
    test(
      `focus stays clear of the bars at ${width}x${height}${zoom ? ', 200% text' : ''}`,
      { skip },
      async () => {
        const failures: string[] = [];
        let total = 0;
        for (const route of ROUTES) {
          const { page, close } = await open(route, width, height, zoom);
          try {
            const { hidden, reached } = await walk(page);
            total += reached.forward.size;
            assert.deepEqual(
              [...reached.backward].sort((a, b) => a - b),
              [...reached.forward].sort((a, b) => a - b),
              `${route}: the same controls are reached in both directions`,
            );
            failures.push(...hidden.map((h) => `${route} ${h}`));
          } finally {
            await close();
          }
        }
        assert.ok(total >= ROUTES.length, `controls were exercised (${total})`);
        assert.deepEqual(failures, []);
      },
    );
  }
}

test(
  'the reserved space follows the real navigation, including the safe area',
  { skip },
  async () => {
    for (const safeArea of [0, 34]) {
      const { page, close } = await open('/profile', 320, 568, false, safeArea);
      try {
        const read = () =>
          page.evaluate(() => ({
            nav: Math.ceil(document.querySelector('.rp-bottomnav')!.getBoundingClientRect().height),
            scroll: parseFloat(getComputedStyle(document.documentElement).scrollPaddingBottom),
            content: parseFloat(
              getComputedStyle(document.querySelector('.rp-content')!).paddingBottom,
            ),
          }));
        for (const size of ['100%', '200%', '300%', '100%']) {
          await page.evaluate((s) => {
            document.documentElement.style.fontSize = s;
          }, size);
          await settle(page);
          const r = await read();
          const where = `${size}, safe area ${safeArea}: ${JSON.stringify(r)}`;
          assert.ok(r.nav >= 68 + safeArea, `${where}: the safe area is inside the navigation`);
          assert.equal(r.scroll, r.nav + 8, `${where}: scroll padding`);
          assert.equal(r.content, r.nav + 32, `${where}: content padding`);
        }
      } finally {
        await close();
      }
    }
  },
);

test(
  'the reserved space follows resizing and rotation, across the desktop breakpoint and back, without a reload',
  { skip },
  async () => {
    // [width, height, bottom inset, is the navigation shown]
    const turns: Array<[number, number, number, boolean]> = [
      [390, 844, 34, true],
      [844, 390, 21, true],
      [1180, 820, 0, false],
      [820, 1180, 20, true],
      [568, 320, 0, true],
      [320, 568, 0, true],
      [1440, 900, 0, false],
      [390, 844, 34, true],
    ];
    for (const zoom of [false, true]) {
      const { page, close } = await open('/stay', 390, 844, zoom);
      try {
        const cdp = await page.createCDPSession();
        await page.evaluate(() => {
          (window as unknown as { sameDocument: boolean }).sameDocument = true;
        });
        for (const [width, height, inset, shown] of turns) {
          await page.setViewport({ width, height, deviceScaleFactor: 1, hasTouch: true });
          await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: { bottom: inset } });
          const where = `${width}x${height}, inset ${inset}${zoom ? ', 200% text' : ''}`;
          // The observer reports after layout, so wait for the published value to match the navigation.
          await page
            .waitForFunction(
              (least) => {
                const nav = document.querySelector('.rp-bottomnav')!.getBoundingClientRect().height;
                const root = getComputedStyle(document.documentElement);
                return (
                  (least ? nav >= least : nav === 0) &&
                  root.getPropertyValue('--bottom-nav-space') === `${Math.ceil(nav)}px` &&
                  parseFloat(root.scrollPaddingBottom) === Math.ceil(nav) + 8
                );
              },
              { timeout: 5000 },
              shown ? 68 + inset : 0,
            )
            .catch(() => assert.fail(`${where}: the reserved space did not follow the navigation`));
          const same = await page.evaluate(
            () => (window as unknown as { sameDocument?: boolean }).sameDocument === true,
          );
          assert.equal(same, true, `${where}: not reloaded`);
        }
      } finally {
        await close();
      }
    }
  },
);

test(
  'a card too tall to fit can be read from top to bottom with the arrow keys and opened with Enter',
  { skip },
  async () => {
    let checked = 0;
    for (const route of ROUTES) {
      const { page, close } = await open(route, 320, 568, true);
      try {
        const box = () =>
          page.evaluate(() => {
            const el = document.activeElement as HTMLElement;
            const r = el.getBoundingClientRect();
            const floor = document.querySelector('.rp-bottomnav')!.getBoundingClientRect().top;
            const ceiling = document.querySelector('.rp-topbar')!.getBoundingClientRect().bottom;
            const hit = (y: number) =>
              el.contains(document.elementFromPoint(r.left + r.width / 2, y));
            return {
              tall: el.matches('#main a[href]') && r.height > floor - ceiling - 16,
              href: el.getAttribute('href'),
              // An edge counts as seen only when it is between the bars and nothing is drawn over it.
              top: r.top >= ceiling && r.top < floor && hit(r.top + 6),
              bottom: r.bottom <= floor && r.bottom > ceiling && hit(r.bottom - 6),
              below: r.top < ceiling,
            };
          });
        let previous = -1;
        for (let i = 0; i < 40; i++) {
          const at = await step(page, false);
          if (!at || at.index === previous) continue;
          previous = at.index;
          let now = await box();
          if (!now.tall) continue;
          checked += 1;
          const seen = { top: now.top, bottom: now.bottom };
          for (const key of ['ArrowUp', 'ArrowDown'] as const) {
            for (let n = 0; n < 30 && !(key === 'ArrowUp' ? seen.top : seen.bottom); n++) {
              await page.keyboard.press(key);
              await new Promise((done) => setTimeout(done, 150));
              now = await box();
              seen.top ||= now.top;
              seen.bottom ||= now.bottom;
            }
          }
          assert.deepEqual(seen, { top: true, bottom: true }, `${route}: ${at.name}`);
          if (checked === 1) {
            await page.keyboard.press('Enter');
            await page.waitForFunction(
              (hash) => location.hash === hash,
              { timeout: 5000 },
              now.href!,
            );
            break;
          }
        }
      } finally {
        await close();
      }
    }
    assert.ok(checked >= 2, `tall cards were exercised (${checked})`);
  },
);
