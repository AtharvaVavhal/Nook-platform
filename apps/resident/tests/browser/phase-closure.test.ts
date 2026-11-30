import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser, Page } from 'puppeteer-core';
import { buildProduction, findChrome, launch } from '../helpers/browser.js';
import { IDS, startFakeApi } from '../helpers/fake-api.js';

const chrome = findChrome();
if (!chrome && process.env.CI) throw new Error('Chrome is required in CI');
const skip = chrome ? false : 'Chrome unavailable; no browser assertions executed';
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

async function open(width = 390, signedIn = true) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width, height: 800, deviceScaleFactor: 1 });
  if (signedIn)
    await page.setCookie({ name: 'nook_resident_session', value: 'fake', url: api.url });
  return { page, ctx };
}
async function ready(page: Page, hash: string) {
  await page.goto(`${api.url}/${hash}`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#page-title');
  await page.waitForFunction(() => !document.querySelector('[aria-busy=true]'));
}

const routes = [
  ['home', '#/', /Good (morning|afternoon|evening),/],
  ['stay', '#/stay', /My Stay/],
  ['rent', '#/rent', /Rent & Invoices/],
  ['invoice', `#/rent/invoice/${IDS.invoice}`, /Invoice/],
  ['payments', '#/payments', /Payments/],
  ['receipt', `#/payments/receipt/${IDS.receipt}`, /Receipt/],
  ['profile', '#/profile', /Profile/],
] as const;

for (const width of [320, 390, 768, 1440]) {
  test(`every resident route at ${width}px`, { skip }, async (t) => {
    for (const [name, hash, title] of routes) {
      await t.test(name, async () => {
        const { page, ctx } = await open(width);
        const errors: string[] = [];
        page.on('pageerror', (error) => errors.push(String(error)));
        try {
          await ready(page, hash);
          assert.match(await page.$eval('#page-title', (el) => el.textContent ?? ''), title);
          assert.equal(await page.$('[role=alert]'), null);
          assert.ok(
            await page.evaluate(
              () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
            ),
            `${name} must fit ${width}px`,
          );
          assert.deepEqual(errors, []);
          const screenshots = process.env.NOOK_RESIDENT_SCREENSHOT_DIR;
          if (screenshots) {
            mkdirSync(screenshots, { recursive: true });
            await page.screenshot({
              path: join(screenshots, `${name}-${width}.png`),
              fullPage: true,
            });
          }
        } finally {
          await ctx.close();
        }
      });
    }
  });
}

test('signed-out deep links show the authentication gate', { skip }, async () => {
  const { page, ctx } = await open(320, false);
  try {
    await page.goto(`${api.url}/#/payments/receipt/${IDS.receipt}`);
    await page.waitForSelector('#phone');
    assert.equal(await page.$('.rp-avatar-btn'), null);
  } finally {
    await ctx.close();
  }
});

test(
  'unknown and malformed resource routes stay local and render not-found',
  { skip },
  async () => {
    const { page, ctx } = await open();
    try {
      for (const hash of ['#/not-a-route', '#/rent/invoice/not-a-uuid']) {
        api.log.length = 0;
        await ready(page, hash);
        assert.equal(await page.$eval('#page-title', (el) => el.textContent), 'Page not found');
        assert.ok(!api.log.some((entry) => entry.path.includes('not-a-uuid')));
      }
    } finally {
      await ctx.close();
    }
  },
);

for (const [hash, path, empty] of [
  ['#/rent', '/api/v1/me/invoices', 'No invoices yet'],
  ['#/payments', '/api/v1/me/payments', 'No payments yet'],
]) {
  test(`loading and empty state for ${hash}`, { skip }, async () => {
    const { page, ctx } = await open();
    let release: (() => Promise<void>) | undefined;
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === path) {
        release = async () => {
          await request.respond({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              data: { items: [], pagination: { page: 1, limit: 10, total: 0, totalPages: 0 } },
            }),
          });
        };
      } else void request.continue();
    });
    try {
      await page.goto(`${api.url}/${hash}`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('#page-title');
      await page.waitForSelector('[aria-busy=true]');
      assert.ok(release, 'the list request is pending');
      await release();
      await page.waitForFunction((text) => document.body.innerText.includes(text), {}, empty);
      assert.equal(await page.$('[role=alert]'), null);
    } finally {
      await ctx.close();
    }
  });
}

test(
  'resource errors recover on retry without disclosing raw server details',
  { skip },
  async () => {
    const { page, ctx } = await open();
    let fail = true;
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/v1/me/payments' && fail) {
        fail = false;
        void request.respond({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ message: 'INTERNAL_DATABASE_DETAILS' }),
        });
      } else void request.continue();
    });
    try {
      await page.goto(`${api.url}/#/payments`);
      await page.waitForSelector('[role=alert]');
      assert.doesNotMatch(
        await page.$eval('body', (el) => el.innerText),
        /INTERNAL_DATABASE_DETAILS/,
      );
      await page.click('[role=alert] button');
      await page.waitForSelector('.rp-list');
      assert.equal(await page.$('[role=alert]'), null);
    } finally {
      await ctx.close();
    }
  },
);

test(
  'session expiration returns to sign-in and route changes move keyboard focus',
  { skip },
  async () => {
    const { page, ctx } = await open();
    try {
      await ready(page, '#/');
      await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
      await page.evaluate(() => {
        location.hash = '#/stay';
      });
      await page.waitForFunction(() => document.activeElement?.id === 'page-title');
      assert.match(await page.$eval('#page-title', (el) => el.textContent ?? ''), /My Stay/);
      assert.ok(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches));
      assert.ok(
        await page.$eval('.rp-avatar-btn', (element) =>
          getComputedStyle(element)
            .transitionDuration.split(',')
            .every((value) => parseFloat(value) <= 0.00001),
        ),
        'reduced motion limits actual transition duration',
      );
      await page.deleteCookie({ name: 'nook_resident_session', url: api.url });
      await page.evaluate(() => {
        location.hash = '#/payments';
      });

      await page.waitForSelector('#phone');
      assert.equal(await page.$('.rp-avatar-btn'), null);
    } finally {
      await ctx.close();
    }
  },
);

test(
  'keyboard focus keeps the profile sign-out control clear of fixed navigation',
  { skip },
  async () => {
    const { page, ctx } = await open();
    try {
      await ready(page, '#/profile');
      for (let index = 0; index < 10; index += 1) {
        await page.keyboard.press('Tab');
        if (await page.evaluate(() => document.activeElement?.textContent?.trim() === 'Sign out'))
          break;
      }
      const bounds = await page.evaluate(() => {
        const focused = document.activeElement;
        const nav = document.querySelector('.rp-bottomnav');
        if (!(focused instanceof HTMLElement) || !nav) return null;
        return {
          text: focused.textContent?.trim(),
          bottom: focused.getBoundingClientRect().bottom,
          navTop: nav.getBoundingClientRect().top,
        };
      });
      assert.equal(bounds?.text, 'Sign out');
      assert.ok(bounds && bounds.bottom <= bounds.navTop, JSON.stringify(bounds));
    } finally {
      await ctx.close();
    }
  },
);
