import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { Browser, Page } from 'puppeteer-core';
import { buildProduction, findChrome, launch } from '../helpers/browser.js';
import { startFakeApi } from '../helpers/fake-api.js';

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
function reset() {
  server.behavior.onboardingRequired = true;
  server.behavior.missingOnboarding = false;
  server.behavior.onboardingFailsOnce = false;
  Object.assign(server.onboarding, {
    step: 0,
    version: 0,
    profileReview: null,
    profileIssue: null,
    profileReviewedAt: null,
    termsVersion: null,
    privacyVersion: null,
    acknowledgedAt: null,
    completedAt: null,
  });
  server.log.length = 0;
}
async function open(width = 390, signedIn = true) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width, height: 844, deviceScaleFactor: 1 });
  if (signedIn)
    await page.setCookie({ name: 'nook_resident_session', value: 'fake', url: server.url });
  return { page, ctx };
}
async function at(page: Page, title: string) {
  await page.waitForFunction(
    (value) => document.querySelector('#onboarding-title')?.textContent === value,
    {},
    title,
  );
  await page.waitForFunction(() => !document.querySelector('[aria-busy=true]'));
}
async function next(page: Page) {
  await page.click('.rp-onboarding__actions .rp-btn--primary');
}
async function capture(page: Page, name: string) {
  const directory = process.env.NOOK_RESIDENT_SCREENSHOT_DIR;
  if (directory) {
    mkdirSync(directory, { recursive: true });
    await page.screenshot({ path: join(directory, name + '.png'), fullPage: true });
  }
}

for (const width of [320, 390, 768, 1440])
  test(
    `six screens, keyboard focus and no horizontal overflow at ${width}px`,
    { skip },
    async () => {
      reset();
      const { page, ctx } = await open(width);
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(String(error)));
      try {
        await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
        await page.goto(server.url + '/#/rent');
        await at(page, 'Welcome to Nook.');
        for (const [index, title] of [
          'Welcome to Nook.',
          'Your profile.',
          'Your accommodation.',
          'Your finances.',
          'Terms & privacy.',
          'Welcome home.',
        ].entries()) {
          await at(page, title);
          assert.equal(await page.evaluate(() => document.activeElement?.id), 'onboarding-title');
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
          assert.equal(
            await page.$('.rp-sidebar'),
            null,
            'dashboard deep links cannot bypass first-login wizard',
          );
          await capture(page, `onboarding-${index + 1}-${width}`);
          if (width === 390) {
            await page.evaluate(() => {
              document.documentElement.style.fontSize = '200%';
            });
            assert.ok(
              await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
              `${title} must fit at 200% text`,
            );
            await page.evaluate(() => {
              document.documentElement.style.removeProperty('font-size');
            });
          }
          if (index === 1) {
            // The text-zoom reset can still be reflowing; wait for stable bounds before clicking.
            await page.locator('input[value=CONFIRMED]').click();
            assert.equal(
              await page.$eval('input[value=CONFIRMED]', (e) => (e as HTMLInputElement).checked),
              true,
            );
          }
          if (index === 3) {
            const copy = await page.$eval(
              '.rp-onboarding__content',
              (e) => (e as HTMLElement).innerText,
            );
            assert.match(copy, /₹6,500\.50/);
            assert.match(copy, /₹9,000\.00/);
            assert.match(copy, /Not yet recorded/);
            assert.doesNotMatch(copy, /₹0\.00/);
          }
          if (index === 4) {
            assert.equal(
              await page.$eval(
                '.rp-onboarding__actions .rp-btn--primary',
                (e) => (e as HTMLButtonElement).disabled,
              ),
              true,
            );
            await page.click('input[type=checkbox]');
          }
          if (index < 5) await next(page);
        }
        assert.ok(server.onboarding.completedAt);
        const writeCount = server.log.filter(
          (entry) => entry.path === '/me/onboarding' && entry.method === 'PUT',
        ).length;
        assert.equal(writeCount, 5);
        assert.ok(
          server.log
            .filter((entry) => entry.method === 'PUT')
            .every((entry) => entry.csrfMatchesCookie),
        );
        await next(page);
        await page.waitForSelector('.rp-shell');
        await page.reload();
        await page.waitForSelector('.rp-shell');
        assert.equal(await page.$('#onboarding-title'), null);
        assert.deepEqual(errors, []);
        assert.ok(
          server.log.every((entry) => entry.method === 'GET' || entry.path === '/me/onboarding'),
        );
      } finally {
        await ctx.close();
      }
    },
  );

test(
  'OTP first login, interrupted progress, correction report, and lost connection resume safely',
  { skip },
  async () => {
    reset();
    const { page, ctx } = await open(390, false);
    try {
      await page.goto(server.url);
      await page.waitForSelector('#phone');
      await page.type('#phone', '9876543210');
      await page.click('button[type=submit]');
      await page.waitForSelector('#otp');
      await page.type('#otp', '123456');
      await at(page, 'Welcome to Nook.');
      server.behavior.onboardingFailsOnce = true;
      await next(page);
      await page.waitForSelector('[role=alert]');
      assert.equal(server.onboarding.step, 0);
      await next(page);
      await at(page, 'Your profile.');
      await page.reload();
      await at(page, 'Your profile.');
      await page.click('input[value=REPORTED]');
      await page.type('#profile-issue', 'Please check my email address.');
      await next(page);
      await at(page, 'Your accommodation.');
      assert.equal(server.onboarding.profileIssue, 'Please check my email address.');
      await page.reload();
      await at(page, 'Your accommodation.');
      assert.equal(server.onboarding.version, 2);
      assert.equal(await page.evaluate(() => localStorage.length + sessionStorage.length), 0);
    } finally {
      await ctx.close();
    }
  },
);

test('missing data stays unknown; text zoom and landscape remain usable', { skip }, async () => {
  reset();
  server.behavior.missingOnboarding = true;
  server.onboarding.step = 2;
  server.onboarding.version = 2;
  server.onboarding.profileReview = 'CONFIRMED';
  const { page, ctx } = await open(390);
  try {
    await page.goto(server.url);
    await at(page, 'Your accommodation.');
    assert.match(
      await page.$eval('.rp-onboarding__content', (e) => e.textContent ?? ''),
      /not ready yet/,
    );
    await next(page);
    await at(page, 'Your finances.');
    const content = await page.$eval('.rp-onboarding__content', (e) => e.textContent ?? '');
    assert.doesNotMatch(content, /₹0/);
    assert.match(content, /does not mean there are no outstanding/);
    await page.addStyleTag({ content: 'html { font-size: 200%; }' });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await capture(page, 'onboarding-missing-zoom-390');
    await page.setViewport({ width: 844, height: 390 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  } finally {
    await ctx.close();
  }
});

test(
  'returning OTP login goes directly to the dashboard; signed-out requests reveal no resident data',
  { skip },
  async () => {
    reset();
    server.behavior.onboardingRequired = false;
    const { page, ctx } = await open(390, false);
    try {
      await page.goto(server.url + '/#/stay');
      await page.waitForSelector('#phone');
      assert.equal(await page.$('#onboarding-title'), null);
      await page.type('#phone', '9876543210');
      await page.click('button[type=submit]');
      await page.waitForSelector('#otp');
      await page.type('#otp', '123456');
      await page.waitForSelector('.rp-shell');
      assert.equal(new URL(page.url()).hash, '#/');
      assert.ok(!server.log.some((entry) => entry.path === '/me/onboarding'));
    } finally {
      await ctx.close();
    }
  },
);

test(
  'long resident and hostel names fit the smallest phone and progress is announced',
  { skip },
  async () => {
    reset();
    server.behavior.dataset = 'long';
    const { page, ctx } = await open(320);
    try {
      await page.goto(server.url);
      await at(page, 'Welcome to Nook.');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.equal(
        await page.$eval('[role=progressbar]', (e) => e.getAttribute('aria-valuenow')),
        '1',
      );
      await next(page);
      await at(page, 'Your profile.');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    } finally {
      server.behavior.dataset = 'normal';
      await ctx.close();
    }
  },
);
