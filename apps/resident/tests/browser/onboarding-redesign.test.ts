import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser, Page } from 'puppeteer-core';
import { buildProduction, findChrome, launch } from '../helpers/browser.js';
import { startFakeApi } from '../helpers/fake-api.js';

/**
 * PR 1B regression and accessibility checks for the redesigned onboarding, run on the real production build at the four phone
 * widths that matter (320, 360, 390, 430). They check the things the redesign promised: nothing scrolls sideways, there is one
 * heading per screen, the primary action is reachable without scrolling, controls are at least 44px and named, keyboard focus
 * is never hidden behind the sticky header or action area, reduced motion really stops the success animation, and no resident
 * data is written to browser storage.
 */
const chrome = findChrome();
if (!chrome && process.env.CI) throw new Error('Chrome is required');
const skip = chrome ? false : 'Chrome unavailable';
let server: Awaited<ReturnType<typeof startFakeApi>>;
let browser: Browser;
before(async () => {
  if (chrome) {
    server = await startFakeApi(buildProduction());
    browser = await launch(chrome);
  }
});
after(async () => {
  await browser?.close();
  await server?.close();
});

function openStep(step: number) {
  server.behavior.onboardingRequired = true;
  server.behavior.missingOnboarding = false;
  server.behavior.onboardingFailsOnce = false;
  Object.assign(server.onboarding, {
    step,
    version: step,
    profileReview: step > 0 ? 'CONFIRMED' : null,
    profileIssue: null,
    profileReviewedAt: null,
    termsVersion: null,
    privacyVersion: null,
    acknowledgedAt: null,
    completedAt: null,
  });
  server.resetInformation();
  server.photoRequests.length = 0;
  server.log.length = 0;
}
async function open(width: number, reduce = false) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  page.setDefaultTimeout(90_000);
  // tsx wraps named functions in a `__name` helper that does not exist in the page; give the page a no-op one.
  await page.evaluateOnNewDocument('window.__name = (f) => f');
  await page.setViewport({ width, height: 844, deviceScaleFactor: 1 });
  await page.setCookie({ name: 'nook_resident_session', value: 'fake', url: server.url });
  await page.emulateMediaFeatures([
    { name: 'prefers-reduced-motion', value: reduce ? 'reduce' : 'no-preference' },
  ]);
  return { page, ctx };
}
async function ready(page: Page) {
  await page.waitForFunction(() => document.querySelector('#onboarding-title')?.textContent);
  await page.waitForFunction(() => !document.querySelector('[aria-busy=true]'));
}
async function capture(page: Page, name: string) {
  const directory = process.env.NOOK_RESIDENT_SCREENSHOT_DIR;
  if (!directory) return;
  mkdirSync(directory, { recursive: true });
  // What a resident sees without scrolling, with the sticky header and action area where they really sit.
  await page.screenshot({ path: join(directory, name + '-viewport.png') });
  // The whole screen in one tall image: the sticky bars are released so they appear once, at the top and bottom.
  const release = await page.addStyleTag({
    content: '.rp-ob-bar,.rp-onboarding__dock{position:static!important}',
  });
  await page.screenshot({ path: join(directory, name + '-full.png'), fullPage: true });
  await release.evaluate((e) => e.remove());
}

const STEP_NAMES = [
  'welcome',
  'profile',
  'information',
  'contacts',
  'accommodation',
  'finances',
  'rules',
  'complete',
];

for (const width of [320, 360, 390, 430])
  test(
    `redesign at ${width}px: every screen fits, has one heading, a reachable action, 44px named controls`,
    { skip },
    async () => {
      for (const step of STEP_NAMES.keys()) {
        openStep(step);
        const { page, ctx } = await open(width);
        try {
          await page.goto(server.url);
          await ready(page);
          await page.evaluate(() => new Promise((r) => setTimeout(r, 1300)));
          const audit = await page.evaluate(() => {
            const visible = (e: Element) => {
              const r = e.getBoundingClientRect();
              const s = getComputedStyle(e);
              return r.width > 0 && r.height > 0 && s.visibility !== 'hidden';
            };
            const name = (e: Element) =>
              (
                e.getAttribute('aria-label') ||
                e.getAttribute('aria-labelledby') ||
                (e as HTMLElement).innerText ||
                e.textContent ||
                ''
              ).trim();
            const controls = [
              ...document.querySelectorAll<HTMLElement>(
                'main button, main a[href], main summary, .rp-ob-bar button, .rp-onboarding__dock button, main input:not([type=radio]):not([type=checkbox]):not([type=file]), main textarea, main select',
              ),
            ].filter(visible);
            const labelled = (e: HTMLElement) =>
              e.matches('input,textarea,select')
                ? Boolean(
                    (e as HTMLInputElement).labels?.length ||
                      e.getAttribute('aria-label') ||
                      e.getAttribute('aria-labelledby'),
                  )
                : name(e).length > 0;
            const dock = document.querySelector('.rp-onboarding__dock')?.getBoundingClientRect();
            const primary = document
              .querySelector('.rp-onboarding__actions .rp-btn--primary')
              ?.getBoundingClientRect();
            return {
              overflow: document.documentElement.scrollWidth - innerWidth,
              h1: document.querySelectorAll('h1').length,
              main: document.querySelectorAll('main').length,
              short: controls
                .filter((e) => e.getBoundingClientRect().height < 44)
                .map((e) => e.id || name(e).slice(0, 24)),
              unnamed: controls.filter((e) => !labelled(e)).map((e) => e.id || e.tagName),
              primaryInView: Boolean(
                primary &&
                  primary.top >= 0 &&
                  primary.bottom <= innerHeight &&
                  primary.right <= innerWidth,
              ),
              dockBottomGap: dock ? Math.round(innerHeight - dock.bottom) : null,
              minInput: Math.min(
                16,
                ...[
                  ...document.querySelectorAll<HTMLElement>(
                    'main input:not([type=checkbox]):not([type=radio]):not([type=file]), main textarea',
                  ),
                ]
                  .filter(visible)
                  .map((e) => parseFloat(getComputedStyle(e).fontSize)),
              ),
            };
          });
          const label = `${STEP_NAMES[step]} @${width}`;
          assert.ok(audit.overflow <= 0, `${label}: sideways scroll ${audit.overflow}px`);
          assert.equal(audit.h1, 1, `${label}: one h1`);
          assert.equal(audit.main, 1, `${label}: one main landmark`);
          assert.deepEqual(audit.short, [], `${label}: controls under 44px`);
          assert.deepEqual(audit.unnamed, [], `${label}: controls without a name`);
          assert.ok(
            audit.primaryInView,
            `${label}: the primary action is visible without scrolling`,
          );
          assert.equal(audit.dockBottomGap, 0, `${label}: the action area is pinned to the bottom`);
          assert.ok(audit.minInput >= 16, `${label}: inputs are 16px or larger`);
          await capture(page, `redesign-${step + 1}-${STEP_NAMES[step]}-${width}`);
        } finally {
          await ctx.close();
        }
      }
    },
  );

test(
  'keyboard focus is never hidden behind the sticky header or action area',
  { skip },
  async () => {
    openStep(2);
    const { page, ctx } = await open(320);
    try {
      await page.goto(server.url);
      await ready(page);
      const hidden: string[] = [];
      for (let i = 0; i < 40; i++) {
        await page.keyboard.press('Tab');
        const result = await page.evaluate(() => {
          const e = document.activeElement as HTMLElement | null;
          if (!e || e === document.body) return null;
          const r = e.getBoundingClientRect();
          const bar = document.querySelector('.rp-ob-bar')!.getBoundingClientRect();
          const dock = document.querySelector('.rp-onboarding__dock')?.getBoundingClientRect();
          const inBar =
            e.closest('.rp-ob-bar') ||
            e.closest('.rp-onboarding__dock') ||
            e.closest('.rp-skip') ||
            e.matches('.rp-skip');
          if (inBar) return null;
          const under = r.top < bar.bottom - 1 || (dock ? r.bottom > dock.top + 1 : false);
          return under ? `${e.id || e.tagName}@${Math.round(r.top)}-${Math.round(r.bottom)}` : null;
        });
        if (result) hidden.push(result);
      }
      assert.deepEqual(hidden, [], 'focused fields stay clear of the sticky areas');
    } finally {
      await ctx.close();
    }
  },
);

for (const step of [0, 1, 2, 3, 4, 5, 6, 7])
  test(
    `text at 200% still fits on screen ${step + 1}: no sideways scroll, action reachable`,
    { skip },
    async () => {
      openStep(step);
      const { page, ctx } = await open(320);
      try {
        await page.goto(server.url);
        await ready(page);
        await page.addStyleTag({
          // Wider letter-spacing stands in for the wider fonts on other platforms (CI renders with different fonts than a Mac).
          content: 'html { font-size: 200% !important; } * { letter-spacing: 0.05em !important; }',
        });
        const m = await page.evaluate(() => ({
          overflow: document.documentElement.scrollWidth - innerWidth,
          wide: [...document.querySelectorAll('body *')]
            .filter((e) => e.getBoundingClientRect().right > innerWidth + 1)
            .slice(0, 6)
            .map(
              (e) =>
                `${e.tagName}.${e.className}#${e.id} right=${Math.round(e.getBoundingClientRect().right)}`,
            ),
          primary: Boolean(
            document
              .querySelector('.rp-onboarding__actions .rp-btn--primary')
              ?.getBoundingClientRect().width,
          ),
        }));
        assert.ok(
          m.overflow <= 0,
          `sideways scroll at 200% text (${m.overflow}px): ${m.wide.join(' | ')}`,
        );
        assert.ok(m.primary);
        await page.$eval('.rp-onboarding__actions .rp-btn--primary', (e) =>
          e.scrollIntoView({ block: 'nearest' }),
        );
      } finally {
        await ctx.close();
      }
    },
  );

test(
  'the success animation runs normally and stops entirely under reduced motion',
  { skip },
  async () => {
    const animated = async (reduce: boolean) => {
      openStep(7);
      const { page, ctx } = await open(390, reduce);
      try {
        await page.goto(server.url);
        await ready(page);
        return await page.evaluate(() => {
          const names = ['.rp-ob-done__ring', '.rp-ob-done__check', '.rp-ob-done__halo'].map(
            (s) => {
              const e = document.querySelector(s);
              return e ? getComputedStyle(e).animationName : 'missing';
            },
          );
          const check = document.querySelector('.rp-ob-done__check');
          return {
            names,
            offset: check ? getComputedStyle(check).strokeDashoffset : '',
            title: document.querySelector('#onboarding-title')?.textContent,
            forge: document.body.innerText.includes('A product of FORGE Technologies'),
          };
        });
      } finally {
        await ctx.close();
      }
    };
    const normal = await animated(false);
    assert.ok(
      normal.names.slice(0, 2).every((n) => n !== 'none' && n !== 'missing'),
      `animates: ${JSON.stringify(normal)}`,
    );
    const still = await animated(true);
    assert.equal(still.names[0], 'none');
    assert.equal(still.names[1], 'none');
    assert.equal(parseFloat(still.offset), 0, 'the check mark is already drawn, not hidden');
    assert.match(still.title ?? '', /^Welcome home(, \w+)?\.$/);
    assert.ok(still.forge, 'the FORGE line is on the completion screen');
  },
);

test(
  'the FORGE line is on login and completion only, and the sign-in page has no storage',
  { skip },
  async () => {
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    try {
      await page.setViewport({ width: 390, height: 844 });
      await page.goto(server.url);
      await page.waitForSelector('#phone');
      assert.match(
        await page.evaluate(() => document.body.innerText),
        /A product of FORGE Technologies/,
      );
      assert.equal(await page.$eval('h1', (e) => e.textContent), 'Welcome home.');
      await capture(page, 'redesign-login-390');
      const stored = await page.evaluate(() => ({
        local: localStorage.length,
        session: sessionStorage.length,
      }));
      assert.deepEqual(stored, { local: 0, session: 0 });
    } finally {
      await ctx.close();
    }
  },
);

test('no resident data reaches browser storage while onboarding', { skip }, async () => {
  openStep(2);
  const { page, ctx } = await open(390);
  try {
    await page.goto(server.url);
    await ready(page);
    await page.type('#i-addressLine1', '12 MG Road');
    const stored = await page.evaluate(async () => ({
      local: localStorage.length,
      session: sessionStorage.length,
      databases: (await indexedDB.databases?.())?.length ?? 0,
    }));
    assert.deepEqual(stored, { local: 0, session: 0, databases: 0 });
  } finally {
    await ctx.close();
  }
});

async function typeInto(page: Page, selector: string, value: string) {
  await page.$eval(selector, (e) => e.scrollIntoView({ block: 'center' }));
  await page.click(selector, { count: 3 });
  await page.type(selector, value);
}
async function fillDetails(page: Page) {
  await typeInto(page, '#i-addressLine1', '12 MG Road');
  await typeInto(page, '#i-city', 'Pune');
  await typeInto(page, '#i-district', 'Pune');
  await typeInto(page, '#i-state', 'Maharashtra');
  await typeInto(page, '#i-pinCode', '411004');
  await page.click('input[name=occupation][value=OTHER]');
}
const chip = (page: Page) =>
  page.$eval('.rp-ob-save', (e) => (e as HTMLElement).innerText.trim()).catch(() => '');
const waitChip = (page: Page, pattern: RegExp) =>
  page.waitForFunction(
    (source) =>
      new RegExp(source).test(
        (document.querySelector('.rp-ob-save') as HTMLElement | null)?.innerText ?? '',
      ),
    {},
    pattern.source,
  );

test(
  'save status: Review required for validation, Couldn’t save for a real failure, Saved only after the server confirms',
  { skip },
  async () => {
    openStep(2);
    const { page, ctx } = await open(390);
    try {
      await page.goto(server.url);
      await ready(page);
      assert.equal(await chip(page), '', 'nothing is claimed before the first save');
      assert.equal(
        await page.$eval('.rp-ob-save', (e) => e.getAttribute('role')),
        'status',
        'announced politely to screen readers',
      );
      await page.locator('.rp-onboarding__actions .rp-btn--primary').click();
      await waitChip(page, /Review required/);
      assert.doesNotMatch(await chip(page), /Not saved|Couldn/);
      await fillDetails(page);
      server.behavior.onboardingFailsOnce = true;
      await page.locator('.rp-onboarding__actions .rp-btn--primary').click();
      await waitChip(page, /Couldn’t save/);
      assert.doesNotMatch(await chip(page), /Review required/);
      await page.locator('.rp-onboarding__actions .rp-btn--primary').click();
      await waitChip(page, /Saved/);
      assert.equal(await chip(page), 'Saved');
    } finally {
      server.behavior.onboardingFailsOnce = false;
      await ctx.close();
    }
  },
);

for (const width of [320, 360, 390, 430])
  test(
    `resend countdown at ${width}px: ring and text share one row, timing comes from the server`,
    { skip },
    async () => {
      const previous = server.behavior.resendAfterSeconds;
      server.behavior.resendAfterSeconds = 60;
      const ctx = await browser.createBrowserContext();
      const page = await ctx.newPage();
      try {
        await page.evaluateOnNewDocument('window.__name = (f) => f');
        await page.setViewport({ width, height: 844 });
        await page.goto(server.url);
        await page.waitForSelector('#phone');
        await page.type('#phone', '9876543210');
        await page.click('button[type=submit]');
        await page.waitForSelector('#otp');
        await page.waitForSelector('.rp-auth__actions .rp-ring');
        const m = await page.evaluate(() => {
          const button = document.querySelector('.rp-auth__actions .rp-ring')!.closest('button')!;
          const ring = button.querySelector('.rp-ring')!.getBoundingClientRect();
          const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
          let node = walker.nextNode();
          while (node && !node.textContent?.trim()) node = walker.nextNode();
          const range = document.createRange();
          range.selectNodeContents(node!);
          const text = range.getBoundingClientRect();
          const b = button.getBoundingClientRect();
          return {
            label: button.innerText.trim(),
            dy: Math.abs(ring.top + ring.height / 2 - (text.top + text.height / 2)),
            ringBeforeText: ring.right <= text.left + 1,
            height: b.height,
            inside: b.left >= 0 && b.right <= innerWidth,
            overflow: document.documentElement.scrollWidth - innerWidth,
          };
        });
        assert.ok(m.dy <= 3, `ring and text centred on one line (off by ${m.dy}px)`);
        assert.ok(m.ringBeforeText, 'ring sits to the left of the text, not above it');
        assert.ok(m.height >= 44 && m.height < 70, `one-line button (${m.height}px)`);
        assert.ok(m.inside && m.overflow <= 0, 'fits the screen');
        assert.match(m.label, /Resend code in (1:00|0:5\d)/, `server said 60s: "${m.label}"`);
        await capture(page, `redesign-otp-resend-${width}`);
      } finally {
        server.behavior.resendAfterSeconds = previous;
        await ctx.close();
      }
    },
  );
