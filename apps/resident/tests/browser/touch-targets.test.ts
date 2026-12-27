// Phase 0 regression tests: every touch target on the signed-in screens is at least 44px tall, and the hero's headings are readable
// on the dark hero. They run in headless Chrome against a production build and the synthetic contract server.
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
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

async function openAt(
  hash: string,
  width: number,
  pending = false,
): Promise<{ page: Page; close: () => Promise<void> }> {
  api.behavior.dataset = 'normal';
  api.behavior.financialPending = pending;
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  // tsx wraps named functions in __name(); the page has no such helper
  await page.evaluateOnNewDocument(() => {
    (window as unknown as { __name: (f: unknown) => unknown }).__name = (f) => f;
  });
  await page.setViewport({ width, height: 800, deviceScaleFactor: 1, hasTouch: width < 1024 });
  await page.setCookie({ name: 'nook_resident_session', value: 'fake', url: api.url });
  await page.goto(`${api.url}/#${hash}`, { waitUntil: 'networkidle0' });
  await page.waitForSelector('h1#page-title');
  return { page, close: () => ctx.close() };
}

/** Interactive elements that are narrower or shorter than 44px. A link inside a banner is judged by its invisible hit area. */
async function smallTargets(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const sel =
      'a[href], button, input:not([type=hidden]), select, textarea, [role=button], [role=tab]';
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(sel))) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0 || el.closest('[hidden], [aria-hidden=true]')) continue;
      if (el.closest('.rp-visually-hidden')) continue;
      if (r.width <= 1 && r.height <= 1) continue; // a visually hidden native input: its visible label is the target
      let h = r.height;
      const w = r.width;
      if (el.closest('.rp-banner') && el.tagName === 'A') {
        // the ::after hit area extends 12px up and down and 6px each side: probe it with real hit testing
        const cx = r.left + r.width / 2;
        const top = document.elementFromPoint(cx, r.top - 11);
        const bottom = document.elementFromPoint(cx, r.bottom + 11);
        if (top === el && bottom === el) h = r.height + 24;
      }
      if (h < 43.5 || w < 24)
        out.push(
          `${(el.textContent || el.getAttribute('aria-label') || el.tagName).trim().slice(0, 40)} (${Math.round(w)}x${Math.round(h)})`,
        );
    }
    return out;
  });
}

const SCREENS: Array<[string, string]> = [
  ['home', '/'],
  ['stay', '/stay'],
  ['rent', '/rent'],
  ['invoice', `/rent/invoice/${IDS.invoice}`],
  ['payments', '/payments'],
  ['receipt', `/payments/receipt/${IDS.receipt}`],
  ['agreement', '/agreement'],
  ['deposits', '/deposits'],
  ['vacating notice', '/vacating-notice'],
  ['profile', '/profile'],
];

for (const width of [320, 390, 1440]) {
  test(`every touch target is at least 44px tall at ${width}px`, { skip }, async () => {
    for (const [name, hash] of SCREENS) {
      const { page, close } = await openAt(hash, width);
      const small = await smallTargets(page);
      await close();
      assert.deepEqual(small, [], `${name} at ${width}px has targets under 44px`);
    }
  });
}

test('the Financial setup pending heading is readable on the dark hero', { skip }, async () => {
  const { page, close } = await openAt('/', 390, true);
  await page.waitForSelector('.rp-hero h2');
  const r = await page.evaluate(() => {
    const h = document.querySelector('.rp-hero h2') as HTMLElement;
    const hero = h.closest('.rp-hero') as HTMLElement;
    const lum = (c: string) => {
      const [r, g, b] = (c.match(/[\d.]+/g) ?? [])
        .slice(0, 3)
        .map(Number)
        .map((v) => {
          const s = v / 255;
          return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        }) as [number, number, number];
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const [a, b] = [
      lum(getComputedStyle(h).color),
      lum(getComputedStyle(hero).backgroundColor),
    ].sort((x, y) => y - x) as [number, number];
    return { text: h.textContent, ratio: (a + 0.05) / (b + 0.05) };
  });
  await close();
  assert.equal(r.text, 'Financial setup pending');
  assert.ok(r.ratio >= 7, `heading contrast is ${r.ratio.toFixed(2)}:1, expected at least 7:1`);
});

test('no headline on a dark hero has less than 4.5:1 contrast', { skip }, async () => {
  for (const pending of [false, true]) {
    const { page, close } = await openAt('/', 390, pending);
    await page.waitForSelector('.rp-hero');
    const worst = await page.evaluate(() => {
      const lum = (c: string) => {
        const [r, g, b] = (c.match(/[\d.]+/g) ?? [])
          .slice(0, 3)
          .map(Number)
          .map((v) => {
            const s = v / 255;
            return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
          }) as [number, number, number];
        return 0.2126 * r + 0.7152 * g + 0.0722 * b;
      };
      let min = 21;
      for (const hero of Array.from(document.querySelectorAll<HTMLElement>('.rp-hero'))) {
        const bg = lum(getComputedStyle(hero).backgroundColor);
        for (const el of Array.from(
          hero.querySelectorAll<HTMLElement>('h2, h3, p, strong, .rp-hero__amount'),
        )) {
          if (!el.textContent?.trim()) continue;
          const [a, b] = [lum(getComputedStyle(el).color), bg].sort((x, y) => y - x) as [
            number,
            number,
          ];
          min = Math.min(min, (a + 0.05) / (b + 0.05));
        }
      }
      return min;
    });
    await close();
    assert.ok(
      worst >= 4.5,
      `pending=${pending}: lowest hero text contrast is ${worst.toFixed(2)}:1`,
    );
  }
});
