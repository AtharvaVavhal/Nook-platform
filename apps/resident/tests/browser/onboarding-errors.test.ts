/**
 * Regression tests for resident onboarding stabilization: what a resident sees and can do when a save is refused.
 * Each scenario below was reproduced first against the real API rules (apps/api/src/resident-self) and the production bundle:
 *   - PUT /me/onboarding/details  → 400 INVALID_PROFILE with a list of field issues
 *   - PUT /me/onboarding/contacts → 400 INVALID_PROFILE (emergency contact missing, or the resident's own number)
 *   - PUT /me/onboarding          → 409 ONBOARDING_INCOMPLETE {photo REQUIRED} (79 bytes), repeated by pressing Continue
 */
import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAABlklEQVR4nBXR4RiFMQiG4Q9hCEMIYQghhDCEEIbwIIQQQgghDOHs9Lu7662+72N8zA/5WB/6YR/7wz/OBx/xkR/10R/34/sGYzAHMlgDHdhgD3xwBgxikIMa9OCOByZjMicyWROd2GRPfHImTGKSk5r05M4HhCFMQYQlqGDCFlw4AkIIKZTQwpUHFmMxF7JYC13YYi98cRYsYpGLWvTirgeUoUxFlKWoYspWXDkKSiiplNLK1QeMYUxDjGWoYcY23DgGRhhplNHGtQc2YzM3slkb3dhmb3xzNmxik5va9ObuB5zhTEec5ahjznbcOQ5OOOmU0871Bw7jMA9yWAc92GEf/HAOHOKQhzr04Z4H/s95534HfCd5S77YL8gb/Zr/FZBQ0HDf679gBDOQYAUaWLADD0782yPIoIIObjyQjGQmkqxEE0t24snJ//BIMqmkk5sPFKOYhRSr0MKKXXhx6h8liiyq6OLWA81oZiPNarSxZjfenP4Hjyabarq5/cBlXOZFLuuiF7vsi1/O/a8Zl7zUpS/38gNq4ZAQG74ASAAAAABJRU5ErkJggg==',
  'base64',
);

function reset(step: number) {
  server.behavior.onboardingRequired = true;
  server.behavior.missingOnboarding = false;
  server.behavior.onboardingFailsOnce = false;
  server.behavior.strictCompletion = true;
  Object.assign(server.onboarding, {
    step,
    version: step,
    profileReview: 'CONFIRMED',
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
async function open(width = 390) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  page.setDefaultTimeout(90_000);
  await page.setViewport({ width, height: 844, deviceScaleFactor: 1 });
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
const INFO = 'Complete your information.';
const CONTACTS = 'Parent, guardian and emergency contacts.';
const RULES = 'Hostel rules and privacy notice.';
const HOME = 'Welcome home, Asha.';
const next = (page: Page) => page.locator('.rp-onboarding__actions .rp-btn--primary').click();
async function typeInto(page: Page, selector: string, value: string) {
  // The action area is sticky, so a field at the bottom edge can sit under it. A person scrolls it clear first; so does the test.
  await page.$eval(selector, (e) => e.scrollIntoView({ block: 'center' }));
  await page.click(selector, { count: 3 });
  await page.type(selector, value);
}
async function fillInfo(page: Page) {
  await typeInto(page, '#i-addressLine1', '12 MG Road');
  await typeInto(page, '#i-city', 'Pune');
  await typeInto(page, '#i-district', 'Pune');
  await typeInto(page, '#i-state', 'Maharashtra');
  await typeInto(page, '#i-pinCode', '411004');
  await page.click('input[name=occupation][value=OTHER]');
}
async function fillEmergency(page: Page, phone = '9811111111') {
  await typeInto(page, '#c-emergency-name', 'Sunita Patil');
  await typeInto(page, '#c-emergency-relation', 'Mother');
  await typeInto(page, '#c-emergency-phone', phone);
}
const text = (page: Page, selector: string) =>
  page.$eval(selector, (e) => e.textContent ?? '').catch(() => '');
const bodyText = (page: Page) => text(page, 'body');
const puts = (path: string, status?: number) =>
  server.log.filter(
    (l) => l.method === 'PUT' && l.path === path && (status === undefined || l.status === status),
  ).length;
const waitText = (page: Page, pattern: RegExp) =>
  page.waitForFunction(
    (source) => new RegExp(source).test(document.body.textContent ?? ''),
    {},
    pattern.source,
  );
const activeId = (page: Page) =>
  page.evaluate(() => {
    const a = document.activeElement as HTMLElement | null;
    return a ? a.id || a.className : '';
  });
async function photoFile() {
  const file = join(mkdtempSync(join(tmpdir(), 'nook-photo-')), 'me.png');
  writeFileSync(file, PNG);
  return file;
}
async function addPhoto(page: Page) {
  const gallery = await page.$('.rp-ob-photo input[type=file]:not([capture])');
  await gallery!.uploadFile(await photoFile());
  await page.waitForSelector('.rp-ob-photo__crop canvas');
  await page.click('.rp-sheet .rp-btn--primary');
}
const SAVED_INFO = {
  addressLine1: '12 MG Road',
  city: 'Pune',
  district: 'Pune',
  state: 'Maharashtra',
  pinCode: '411004',
  country: 'India',
  occupation: 'OTHER',
};
const SAVED_CONTACTS = {
  emergency: { name: 'Sunita Patil', relation: 'Mother', phone: '9811111111' },
  sameAsGuardian: false,
};

test(
  'details: an empty form lists each missing field in plain words, focuses the list, and does not ask the server twice',
  { skip },
  async () => {
    reset(2);
    const { page, ctx } = await open();
    try {
      await page.goto(server.url);
      await at(page, INFO);
      await next(page);
      await page.waitForSelector('.rp-ob-summary');
      const summary = await text(page, '.rp-ob-summary');
      assert.match(summary, /6 things need your attention/);
      assert.match(summary, /Enter your address\./);
      assert.match(summary, /Enter your city\./);
      assert.match(summary, /Enter your district\./);
      assert.match(summary, /Enter your state\./);
      assert.match(summary, /Enter your 6-digit PIN code\./);
      assert.match(summary, /Choose what you do: student, working or something else\./);
      assert.doesNotMatch(await bodyText(page), /This is needed/);
      assert.equal(puts('/me/onboarding/details', 400), 1);
      // Keyboard and screen readers land on the list; each entry jumps to its field.
      assert.equal(await page.evaluate(() => document.activeElement?.className), 'rp-ob-summary');
      await page.click('.rp-ob-summary li:nth-child(2) button');
      assert.equal(await activeId(page), 'i-city');
      assert.equal(
        await page.$eval('#i-city', (e) => e.getAttribute('aria-describedby')),
        'i-city-err',
      );
      assert.equal(await page.$eval('#i-city', (e) => e.getAttribute('aria-invalid')), 'true');
      // Pressing Continue again with nothing changed does not repeat the same refused request.
      await next(page);
      await new Promise((r) => setTimeout(r, 400));
      assert.equal(puts('/me/onboarding/details'), 1, 'no second request for identical input');
      assert.equal(await page.evaluate(() => document.activeElement?.className), 'rp-ob-summary');
      // Fixing it works, and the progress moves on.
      await fillInfo(page);
      await next(page);
      await at(page, CONTACTS);
      assert.equal(puts('/me/onboarding/details', 200), 1);
    } finally {
      await ctx.close();
    }
  },
);

test(
  'details: a PIN code that is not 6 digits says so on the PIN field only',
  { skip },
  async () => {
    reset(2);
    const { page, ctx } = await open();
    try {
      await page.goto(server.url);
      await at(page, INFO);
      await fillInfo(page);
      await typeInto(page, '#i-pinCode', '4110');
      await next(page);
      await page.waitForSelector('.rp-ob-summary');
      assert.match(await text(page, '.rp-ob-summary'), /^1 thing needs your attention/);
      assert.match(await text(page, '#i-pinCode-err'), /6 digits/);
      assert.equal(await page.$('#i-city-err'), null);
      // Typed values are kept.
      assert.equal(await page.$eval('#i-city', (e) => (e as HTMLInputElement).value), 'Pune');
    } finally {
      await ctx.close();
    }
  },
);

test(
  'contacts: a missing emergency contact and the resident’s own number get their own wording',
  { skip },
  async () => {
    reset(3);
    server.information.details = SAVED_INFO;
    const { page, ctx } = await open();
    try {
      await page.goto(server.url);
      await at(page, CONTACTS);
      await next(page);
      await page.waitForSelector('.rp-ob-summary');
      assert.match(
        await text(page, '.rp-ob-summary'),
        /Add an emergency contact: their name, relationship and mobile number\./,
      );
      assert.equal(puts('/me/onboarding/contacts', 400), 1);
      await page.click('.rp-ob-summary li:first-child button');
      assert.equal(await activeId(page), 'c-emergency-name');
      await fillEmergency(page, '9876543210');
      await next(page);
      await waitText(page, /This is your own number/);
      assert.match(await text(page, '#c-emergency-phone-err'), /someone else’s/);
      await typeInto(page, '#c-emergency-phone', '9811111111');
      await next(page);
      await at(page, 'Your accommodation.');
    } finally {
      await ctx.close();
    }
  },
);

test(
  'a stale version reloads the saved place, keeps what was typed, and succeeds on the next press',
  { skip },
  async () => {
    reset(2);
    const { page, ctx } = await open();
    try {
      await page.goto(server.url);
      await at(page, INFO);
      await fillInfo(page);
      // Something else (another device, the hostel) moved the saved progress on after this page loaded.
      server.onboarding.version += 1;
      await next(page);
      await waitText(page, /Your saved progress changed/);
      assert.equal(await page.$eval('#i-city', (e) => (e as HTMLInputElement).value), 'Pune');
      assert.equal(await page.$eval('#i-pinCode', (e) => (e as HTMLInputElement).value), '411004');
      assert.equal(puts('/me/onboarding/details', 409), 1);
      await next(page);
      await at(page, CONTACTS);
      assert.equal(puts('/me/onboarding/details', 200), 1);
    } finally {
      await ctx.close();
    }
  },
);

test('a double submit sends one request', { skip }, async () => {
  reset(2);
  const { page, ctx } = await open();
  try {
    await page.goto(server.url);
    await at(page, INFO);
    await fillInfo(page);
    await page.evaluate(() => {
      const form = document.getElementById('rp-info-form') as HTMLFormElement;
      form.requestSubmit();
      form.requestSubmit();
      form.requestSubmit();
    });
    await at(page, CONTACTS);
    assert.equal(puts('/me/onboarding/details'), 1);
    await fillEmergency(page);
    await page.evaluate(() => {
      const form = document.getElementById('rp-contacts-form') as HTMLFormElement;
      form.requestSubmit();
      form.requestSubmit();
    });
    await at(page, 'Your accommodation.');
    assert.equal(puts('/me/onboarding/contacts'), 1);
  } finally {
    await ctx.close();
  }
});

test('saved progress survives a refresh and an interrupted session', { skip }, async () => {
  reset(2);
  const { page, ctx } = await open();
  try {
    await page.goto(server.url);
    await at(page, INFO);
    await fillInfo(page);
    await next(page);
    await at(page, CONTACTS);
    await page.reload();
    await at(page, CONTACTS);
    // The address saved on the previous screen is still there when the resident goes back.
    await page.click('.rp-onboarding__actions .rp-btn--ghost');
    await at(page, INFO);
    assert.equal(await page.$eval('#i-city', (e) => (e as HTMLInputElement).value), 'Pune');
  } finally {
    await ctx.close();
  }
});

test(
  'required photo: the rules screen says so up front, takes the resident to add it, and brings them back to finish with no refused request',
  { skip },
  async () => {
    reset(6);
    server.information.photo.policy = 'REQUIRED';
    server.information.details = SAVED_INFO;
    server.information.contacts = SAVED_CONTACTS;
    const { page, ctx } = await open();
    try {
      await page.goto(server.url);
      await at(page, RULES);
      assert.match(await bodyText(page), /Your hostel needs a photo of you before you can finish/);
      await page.click('.rp-onboarding__consent input');
      await page.click('.rp-banner .rp-ob-link');
      await at(page, INFO);
      assert.match(await bodyText(page), /Your hostel needs a photo before you finish/);
      await addPhoto(page);
      // The photo was the last thing missing: straight back to the rules, not on to the next screen.
      await at(page, RULES);
      assert.doesNotMatch(await bodyText(page), /needs a photo of you before you can finish/);
      await next(page);
      await at(page, HOME);
      assert.equal(puts('/me/onboarding', 409), 0, 'the resident never hit a refusal');
      assert.equal(server.photoRequests.length, 1);
    } finally {
      server.information.photo.policy = 'OPTIONAL';
      await ctx.close();
    }
  },
);

test(
  'required photo: finishing anyway is refused once, explained, and the resident is returned to finish after adding it',
  { skip },
  async () => {
    reset(6);
    server.information.photo.policy = 'REQUIRED';
    server.information.details = SAVED_INFO;
    server.information.contacts = SAVED_CONTACTS;
    const { page, ctx } = await open();
    try {
      await page.goto(server.url);
      await at(page, RULES);
      await page.click('.rp-onboarding__consent input');
      await next(page);
      await at(page, INFO);
      assert.equal(puts('/me/onboarding', 409), 1);
      assert.match(await bodyText(page), /Your hostel needs a photo before you finish/);
      await addPhoto(page);
      await at(page, RULES);
      await next(page);
      await at(page, HOME);
      assert.equal(puts('/me/onboarding', 409), 1, 'exactly one refusal, not a loop');
    } finally {
      server.information.photo.policy = 'OPTIONAL';
      await ctx.close();
    }
  },
);

test(
  'finishing with unsaved details goes to the details screen, then returns to the rules',
  { skip },
  async () => {
    reset(6);
    server.information.contacts = SAVED_CONTACTS;
    const { page, ctx } = await open();
    try {
      await page.goto(server.url);
      await at(page, RULES);
      await page.click('.rp-onboarding__consent input');
      await next(page);
      await at(page, INFO);
      assert.match(await bodyText(page), /address and occupation haven’t been saved/);
      await fillInfo(page);
      await next(page);
      await at(page, RULES);
      await next(page);
      await at(page, HOME);
    } finally {
      await ctx.close();
    }
  },
);

test('a refused finish with nothing recognised reloads instead of guessing', { skip }, async () => {
  reset(6);
  server.information.details = SAVED_INFO;
  server.information.contacts = SAVED_CONTACTS;
  const { page, ctx } = await open();
  try {
    await page.goto(server.url);
    await at(page, RULES);
    await page.click('.rp-onboarding__consent input');
    // Progress moved on elsewhere while this page was open.
    server.onboarding.version += 1;
    await next(page);
    await waitText(page, /Your saved progress changed/);
    assert.equal(puts('/me/onboarding', 409), 1);
  } finally {
    await ctx.close();
  }
});

for (const width of [320, 360, 390, 430])
  test(
    `mobile ${width}px: forms, error list and footer fit, stay reachable and keep 44px targets`,
    { skip },
    async () => {
      reset(2);
      const { page, ctx } = await open(width);
      try {
        const measure = () =>
          page.evaluate(() => {
            const w = window.innerWidth;
            const primary = document
              .querySelector('.rp-onboarding__actions .rp-btn--primary')
              ?.getBoundingClientRect();
            const inputs = [
              ...document.querySelectorAll<HTMLInputElement>(
                'main input:not([type=radio]):not([type=checkbox]):not([type=file])',
              ),
            ];
            const small = [
              ...document.querySelectorAll<HTMLElement>(
                'main button, main .rp-btn, main input:not([type=radio]):not([type=checkbox]):not([type=file])',
              ),
            ]
              .filter((e) => e.offsetParent !== null)
              .filter((e) => e.getBoundingClientRect().height < 44)
              .map((e) => e.id || e.textContent?.trim().slice(0, 30) || e.tagName);
            return {
              overflow: document.documentElement.scrollWidth - w,
              primaryInside: Boolean(primary && primary.left >= 0 && primary.right <= w),
              primaryWidth: primary?.width ?? 0,
              minFont: Math.min(...inputs.map((i) => parseFloat(getComputedStyle(i).fontSize))),
              small,
              w,
            };
          });
        await page.goto(server.url);
        await at(page, INFO);
        let m = await measure();
        assert.ok(m.overflow <= 0, `no sideways scroll on the form (${m.overflow}px)`);
        assert.ok(m.primaryInside, 'Continue is inside the screen');
        // Back is now a 52px icon beside Continue, so Continue fills the rest of the row.
        assert.ok(m.primaryWidth >= m.w - 130, `Continue fills the row (${m.primaryWidth})`);
        assert.ok(m.minFont >= 16, `inputs are 16px+, so iOS does not zoom (${m.minFont})`);
        assert.deepEqual(m.small, [], 'every tappable control is at least 44px tall');
        await next(page);
        await page.waitForSelector('.rp-ob-summary');
        m = await measure();
        assert.ok(m.overflow <= 0, `no sideways scroll with the error list (${m.overflow}px)`);
        assert.deepEqual(m.small, [], 'error-list entries are tappable');
        // The list is on screen after a failed save, not above the fold.
        // Smooth scrolling is still moving for a moment: wait until the list stops.
        await page.waitForFunction(
          () => {
            const w = window as unknown as { __y?: number; __n?: number };
            const y = window.scrollY;
            w.__n = w.__y === y ? (w.__n ?? 0) + 1 : 0;
            w.__y = y;
            return w.__n >= 4;
          },
          { polling: 100 },
        );
        const top = await page.$eval('.rp-ob-summary', (e) => e.getBoundingClientRect().top);
        assert.ok(top >= -1 && top < 844, `the list is visible (${top})`);
        // Contacts screen, with its own error list.
        reset(3);
        server.information.details = SAVED_INFO;
        await page.goto(server.url + '/?r=' + width);
        await page.reload();
        await at(page, CONTACTS);
        await next(page);
        await page.waitForSelector('.rp-ob-summary');
        m = await measure();
        assert.ok(m.overflow <= 0, `no sideways scroll on contacts (${m.overflow}px)`);
        assert.ok(m.primaryInside, 'Continue is inside the screen on contacts');
        assert.deepEqual(m.small, [], 'contacts controls are tappable');
      } finally {
        await ctx.close();
      }
    },
  );
