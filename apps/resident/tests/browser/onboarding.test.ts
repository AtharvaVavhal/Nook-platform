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
  server.resetInformation();
  server.photoRequests.length = 0;
  server.log.length = 0;
}
async function open(width = 390, signedIn = true) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  // Browser test files run in parallel on a small CI runner; waiting longer never weakens an assertion.
  page.setDefaultTimeout(90_000);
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
  // locator waits for stable bounds: a click straight after the text-zoom reset could miss.
  await page.locator('.rp-onboarding__actions .rp-btn--primary').click();
}
async function typeInto(page: Page, selector: string, value: string) {
  // The action area is sticky, so a field at the bottom edge can sit under it. A person scrolls it clear first; so does the test.
  await page.$eval(selector, (e) => e.scrollIntoView({ block: 'center' }));
  await page.click(selector, { count: 3 });
  await page.type(selector, value);
}
async function fillInfo(page: Page, occupation: 'STUDENT' | 'WORKING' | 'OTHER' = 'STUDENT') {
  await typeInto(page, '#i-addressLine1', '12 MG Road');
  await typeInto(page, '#i-city', 'Pune');
  await typeInto(page, '#i-district', 'Pune');
  await typeInto(page, '#i-state', 'Maharashtra');
  await typeInto(page, '#i-pinCode', '411004');
  await page.click(`input[name=occupation][value=${occupation}]`);
  if (occupation === 'STUDENT') {
    await typeInto(page, '#i-institution', 'COEP');
    await typeInto(page, '#i-course', 'B.Tech');
    await typeInto(page, '#i-academicYear', 'Second');
  }
  if (occupation === 'WORKING') await typeInto(page, '#i-employer', 'Acme Ltd');
}
async function fillEmergency(page: Page, phone = '9811111111') {
  await typeInto(page, '#c-emergency-name', 'Sunita Patil');
  await typeInto(page, '#c-emergency-relation', 'Mother');
  await typeInto(page, '#c-emergency-phone', phone);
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
    `eight screens, keyboard focus and no horizontal overflow at ${width}px`,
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
          'Review your profile.',
          'Complete your information.',
          'Parent, guardian and emergency contacts.',
          'Your accommodation.',
          'Financial information.',
          'Hostel rules and privacy notice.',
          'Welcome home, Asha.',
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
          if (index === 2) await fillInfo(page);
          if (index === 3) await fillEmergency(page);
          if (index === 5) {
            const copy = await page.$eval(
              '.rp-onboarding__content',
              (e) => (e as HTMLElement).innerText,
            );
            assert.match(copy, /₹6,500\.50/);
            assert.match(copy, /₹9,000\.00/);
            assert.match(copy, /Not yet recorded/);
            assert.doesNotMatch(copy, /₹0\.00/);
          }
          if (index === 6) {
            assert.equal(
              await page.$eval('.rp-onboarding__actions .rp-btn--primary', (e) =>
                e.getAttribute('aria-disabled'),
              ),
              'true',
            );
            await page.click('input[type=checkbox]');
          }
          if (index < 7) await next(page);
        }
        assert.ok(server.onboarding.completedAt);
        const writeCount = server.log.filter(
          (entry) => entry.path === '/me/onboarding' && entry.method === 'PUT',
        ).length;
        assert.equal(writeCount, 5);
        assert.ok(server.information.details && server.information.contacts);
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
          server.log.every(
            (entry) => entry.method === 'GET' || entry.path.startsWith('/me/onboarding'),
          ),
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
      await at(page, 'Review your profile.');
      await page.reload();
      await at(page, 'Review your profile.');
      await page.click('input[value=REPORTED]');
      await page.type('#profile-issue', 'Please check my email address.');
      await next(page);
      await at(page, 'Complete your information.');
      assert.equal(server.onboarding.profileIssue, 'Please check my email address.');
      await page.reload();
      await at(page, 'Complete your information.');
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
  server.onboarding.step = 4;
  server.onboarding.version = 4;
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
    await at(page, 'Financial information.');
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
      await at(page, 'Review your profile.');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    } finally {
      server.behavior.dataset = 'normal';
      await ctx.close();
    }
  },
);

async function openAt(step: number, width = 390) {
  reset();
  server.onboarding.step = step;
  server.onboarding.version = step;
  server.onboarding.profileReview = 'CONFIRMED';
  return open(width);
}
const choosePhoto = async (page: Page, path: string) => {
  const gallery = await page.$('.rp-ob-photo input[type=file]:not([capture])');
  await gallery!.uploadFile(path);
  await page.waitForSelector('.rp-ob-photo__crop canvas');
};

test(
  'information: occupation shows only the matching fields, validates on the server, saves and resumes',
  { skip },
  async () => {
    const { page, ctx } = await openAt(2);
    try {
      await page.goto(server.url);
      await at(page, 'Complete your information.');
      assert.equal(await page.$('#i-institution'), null);
      assert.equal(await page.$('#i-employer'), null);
      assert.equal(
        await page.$('#i-country'),
        null,
        'country is shown as text until Change is used',
      );
      assert.match(await text(page, '.rp-ob-country'), /India/);
      await page.click('.rp-ob-country .rp-ob-link');
      assert.equal(await page.$eval('#i-country', (e) => (e as HTMLInputElement).value), 'India');
      await page.click('input[name=occupation][value=STUDENT]');
      assert.ok(await page.$('#i-institution'));
      await page.click('input[name=occupation][value=WORKING]');
      assert.equal(await page.$('#i-institution'), null);
      assert.ok(await page.$('#i-employer'));
      assert.ok(await page.$('#i-designation'));
      await page.click('input[name=occupation][value=OTHER]');
      assert.equal(await page.$('#i-employer'), null);
      await next(page);
      await page.waitForSelector('#i-addressLine1-err');
      assert.equal(server.onboarding.step, 2);
      await fillInfo(page, 'WORKING');
      await typeInto(page, '#i-pinCode', '41100');
      await next(page);
      await page.waitForSelector('#i-pinCode-err');
      await typeInto(page, '#i-pinCode', '411004');
      await next(page);
      await at(page, 'Parent, guardian and emergency contacts.');
      assert.equal(server.onboarding.step, 3);
      assert.equal(server.information.details?.employer, 'Acme Ltd');
      await page.reload();
      await at(page, 'Parent, guardian and emergency contacts.');
      await page.click('.rp-onboarding__actions .rp-btn--ghost');
      await at(page, 'Complete your information.');
      assert.equal(
        await page.$eval('#i-addressLine1', (e) => (e as HTMLInputElement).value),
        '12 MG Road',
      );
      assert.equal(
        await page.$eval('#i-employer', (e) => (e as HTMLInputElement).value),
        'Acme Ltd',
      );
    } finally {
      await ctx.close();
    }
  },
);

test(
  'contacts: own number, wrong numbers and a locked on-file contact are explained',
  { skip },
  async () => {
    const { page, ctx } = await openAt(3);
    server.information.contactOnFile = {
      name: 'Sunita Patil',
      relation: null,
      phone: '+919811111111',
    };
    try {
      await page.goto(server.url);
      await at(page, 'Parent, guardian and emergency contacts.');
      assert.equal(
        await page.$eval('#c-emergency-name', (e) => (e as HTMLInputElement).value),
        'Sunita Patil',
      );
      assert.equal(
        await page.$eval('#c-emergency-name', (e) => (e as HTMLInputElement).disabled),
        true,
      );
      assert.equal(
        await page.$eval('#c-emergency-phone', (e) => (e as HTMLInputElement).disabled),
        true,
      );
      assert.equal(
        await page.$eval('#c-emergency-relation', (e) => (e as HTMLInputElement).disabled),
        false,
      );
      assert.match(
        await page.$eval('.rp-ob-form', (e) => e.textContent ?? ''),
        /don’t have to share this/,
      );
      // For an adult the guardian block is folded away until asked for (a minor's is always open).
      assert.equal(await page.$('#c-guardian-name'), null);
      await page.click('#c-guardian-open');
      await typeInto(page, '#c-guardian-name', 'Ravi Patil');
      await typeInto(page, '#c-guardian-relation', 'Father');
      await typeInto(page, '#c-guardian-phone', '98 7654 3210'); // the resident's own sign-in number
      await typeInto(page, '#c-emergency-relation', 'Mother');
      await next(page);
      await page.waitForSelector('#c-guardian-phone-err');
      assert.match(
        await page.$eval('#c-guardian-phone-err', (e) => e.textContent ?? ''),
        /your own number/,
      );
      assert.equal(server.onboarding.step, 3);
      await typeInto(page, '#c-guardian-phone', '9822222222');
      await next(page);
      await at(page, 'Your accommodation.');
      assert.equal(server.onboarding.step, 4);
    } finally {
      await ctx.close();
    }
  },
);

test('contacts: a guardian can also be the emergency contact', { skip }, async () => {
  const { page, ctx } = await openAt(3);
  try {
    await page.goto(server.url);
    await at(page, 'Parent, guardian and emergency contacts.');
    await page.click('.rp-ob-form input[type=checkbox]');
    assert.equal(await page.$('#c-emergency-name'), null);
    await typeInto(page, '#c-guardian-name', 'Ravi Patil');
    await typeInto(page, '#c-guardian-relation', 'Father');
    await typeInto(page, '#c-guardian-phone', '9822222222');
    await next(page);
    await at(page, 'Your accommodation.');
    assert.equal((server.information.contacts as { sameAsGuardian: boolean }).sameAsGuardian, true);
  } finally {
    await ctx.close();
  }
});

test(
  'minor: guardian is required and the final screen needs a guardian acknowledgement',
  { skip },
  async () => {
    const { page, ctx } = await openAt(3);
    server.information.minor = true;
    try {
      await page.goto(server.url);
      await at(page, 'Parent, guardian and emergency contacts.');
      assert.match(await page.$eval('.rp-ob-form', (e) => e.textContent ?? ''), /under 18/);
      await fillEmergency(page);
      await next(page);
      await page.waitForSelector('#c-guardian-name ~ *, .rp-ob-field__err');
      assert.equal(server.onboarding.step, 3);
      await typeInto(page, '#c-guardian-name', 'Ravi Patil');
      await typeInto(page, '#c-guardian-relation', 'Father');
      await typeInto(page, '#c-guardian-phone', '9822222222');
      await next(page);
      await at(page, 'Your accommodation.');
      await next(page);
      await at(page, 'Financial information.');
      await next(page);
      await at(page, 'Hostel rules and privacy notice.');
      const boxes = await page.$$('.rp-onboarding__consent input');
      assert.equal(boxes.length, 2, 'resident and guardian acknowledgements');
      await boxes[0]!.click();
      assert.equal(
        await page.$eval('.rp-onboarding__actions .rp-btn--primary', (e) =>
          e.getAttribute('aria-disabled'),
        ),
        'true',
      );
      await boxes[1]!.click();
      await next(page);
      await page.waitForFunction(
        () => document.querySelector('#onboarding-title')?.textContent === 'Welcome home, Asha.',
      );
      assert.equal(server.information.guardianAcknowledged, true);
    } finally {
      await ctx.close();
    }
  },
);

test(
  'photo: choose, crop and upload; remove; a minor needs consent recorded by the hostel',
  { skip },
  async () => {
    const { page, ctx } = await openAt(2);
    const { mkdtempSync, writeFileSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const png = join(mkdtempSync(join(tmpdir(), 'nook-photo-')), 'me.png');
    writeFileSync(
      png,
      Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAABlklEQVR4nBXR4RiFMQiG4Q9hCEMIYQghhDCEEIbwIIQQQgghDOHs9Lu7662+72N8zA/5WB/6YR/7wz/OBx/xkR/10R/34/sGYzAHMlgDHdhgD3xwBgxikIMa9OCOByZjMicyWROd2GRPfHImTGKSk5r05M4HhCFMQYQlqGDCFlw4AkIIKZTQwpUHFmMxF7JYC13YYi98cRYsYpGLWvTirgeUoUxFlKWoYspWXDkKSiiplNLK1QeMYUxDjGWoYcY23DgGRhhplNHGtQc2YzM3slkb3dhmb3xzNmxik5va9ObuB5zhTEec5ahjznbcOQ5OOOmU0871Bw7jMA9yWAc92GEf/HAOHOKQhzr04Z4H/s95534HfCd5S77YL8gb/Zr/FZBQ0HDf679gBDOQYAUaWLADD0782yPIoIIObjyQjGQmkqxEE0t24snJ//BIMqmkk5sPFKOYhRSr0MKKXXhx6h8liiyq6OLWA81oZiPNarSxZjfenP4Hjyabarq5/cBlXOZFLuuiF7vsi1/O/a8Zl7zUpS/38gNq4ZAQG74ASAAAAABJRU5ErkJggg==',
        'base64',
      ),
    );
    try {
      await page.goto(server.url);
      await at(page, 'Complete your information.');
      const text = await page.$eval('.rp-ob-photo', (e) => e.textContent ?? '');
      assert.match(text, /optional/i);
      assert.match(text, /Other residents never can/);
      assert.ok(await page.$('.rp-ob-photo input[capture]'), 'a camera control exists');
      await choosePhoto(page, png);
      await page.click('.rp-sheet .rp-btn--primary');
      await page.waitForSelector('.rp-ob-photo__avatar img');
      assert.equal(server.photoRequests.length, 1);
      await page.reload();
      await page.waitForSelector('.rp-ob-photo__avatar img');
      await page.click('.rp-ob-photo__actions .rp-btn--ghost');
      await page.waitForFunction(() => !document.querySelector('.rp-ob-photo__avatar img'));
      assert.equal(server.information.photo.present, false);
      server.information.minor = true;
      await page.reload();
      await at(page, 'Complete your information.');
      // Until the hostel records the guardian's consent there is nothing to tick: the controls are disabled and explained.
      const note = await page.$eval('.rp-ob-photo', (e) => e.textContent ?? '');
      assert.match(note, /hostel needs to record your parent or guardian/);
      assert.equal(
        await page.$('.rp-ob-photo input[type=checkbox]'),
        null,
        'no self-declared consent box',
      );
      assert.equal(
        await page.$eval('.rp-ob-photo', (e) => (e as HTMLFieldSetElement).disabled),
        true,
      );
      assert.equal(server.photoRequests.length, 1);
      // Once management has recorded it, the minor can add a photograph.
      server.information.photo.guardianConsentRecorded = true;
      await page.reload();
      await at(page, 'Complete your information.');
      assert.equal(await page.$('.rp-ob-photo input[type=checkbox]'), null);
      await choosePhoto(page, png);
      await page.click('.rp-sheet .rp-btn--primary');
      await page.waitForSelector('.rp-ob-photo__avatar img');
      assert.equal(server.photoRequests.length, 2);
    } finally {
      await ctx.close();
    }
  },
);

test(
  'rules screen: no 18-or-older contradiction for minors; photo retention is stated as policy, not automation',
  { skip },
  async () => {
    const { page, ctx } = await openAt(6);
    try {
      server.information.minor = true;
      await page.goto(server.url);
      await at(page, 'Hostel rules and privacy notice.');
      const text = await page.$eval('.rp-onboarding__content', (e) => (e as HTMLElement).innerText);
      assert.doesNotMatch(text, /You must be 18 or older/);
      assert.match(text, /under 18 can stay only where the hostel allows it/);
      assert.match(text, /policy is to remove your photograph.*within 30 days after you check out/);
      assert.match(text, /You cannot give that consent yourself in the portal/);
      assert.doesNotMatch(text, /automatically/i, 'nothing claims automatic enforcement');
    } finally {
      await ctx.close();
    }
  },
);

test(
  'photo: hidden when the hostel turns it off, cannot be removed when required',
  { skip },
  async () => {
    const { page, ctx } = await openAt(2);
    try {
      server.information.photo.policy = 'OFF';
      await page.goto(server.url);
      await at(page, 'Complete your information.');
      assert.equal(await page.$('.rp-ob-photo'), null);
      server.information.photo.policy = 'REQUIRED';
      server.information.photo.present = true;
      await page.reload();
      await at(page, 'Complete your information.');
      assert.equal(await page.$('.rp-ob-photo__actions .rp-btn--ghost'), null);
    } finally {
      await ctx.close();
    }
  },
);

test(
  'a verified section is locked and changes go through a correction request',
  { skip },
  async () => {
    const { page, ctx } = await openAt(2);
    server.information.details = {
      addressLine1: '1 Old Road',
      city: 'Pune',
      district: 'Pune',
      state: 'Maharashtra',
      pinCode: '411001',
      country: 'India',
      occupation: 'OTHER',
    };
    server.information.detailsVerified = true;
    try {
      await page.goto(server.url);
      await at(page, 'Complete your information.');
      assert.equal(
        await page.$eval('#i-addressLine1', (e) => (e as HTMLInputElement).disabled),
        true,
      );
      await page.click('.rp-ob-link');
      await page.type('.rp-ob-ask textarea', 'My street name is spelt wrongly.');
      await page.click('.rp-ob-ask .rp-btn');
      await page.waitForFunction(() =>
        document.body.textContent?.includes('Your hostel has your request'),
      );
      assert.equal(server.information.openCorrections[0]?.section, 'DETAILS');
    } finally {
      await ctx.close();
    }
  },
);

test(
  'no screen repeats a Powered-by footer, and the header reads Step 1 of 8',
  { skip },
  async () => {
    const { page, ctx } = await openAt(0, 320);
    try {
      await page.goto(server.url);
      await at(page, 'Welcome to Nook.');
      assert.equal(await page.$('.rp-onboarding__powered'), null);
      const body = await page.evaluate(() => document.body.innerText);
      assert.doesNotMatch(
        body,
        /Powered by Nook|FORGE/,
        'branding is on login and completion only',
      );
      assert.match(
        await page.$eval('.rp-ob-bar', (e) => (e as HTMLElement).innerText),
        /Step 1 of 8/,
      );
      assert.equal(
        await page.$eval('[role=progressbar]', (e) => e.getAttribute('aria-valuemax')),
        '8',
      );
    } finally {
      await ctx.close();
    }
  },
);

test(
  'required photograph: finishing without one explains why and returns to the photo screen',
  { skip },
  async () => {
    const { page, ctx } = await openAt(6);
    server.information.photo.policy = 'REQUIRED';
    try {
      await page.goto(server.url);
      await at(page, 'Hostel rules and privacy notice.');
      const notice = await page.$eval(
        '.rp-onboarding__terms:last-of-type',
        (e) => e.textContent ?? '',
      );
      assert.match(notice, /Your hostel requires a photograph/);
      assert.doesNotMatch(notice, /optional/);
      await page.click('.rp-onboarding__consent input');
      await next(page);
      await at(page, 'Complete your information.');
      const text = await page.$eval('body', (e) => e.textContent ?? '');
      assert.match(text, /Your hostel needs a photo before you finish/);
      assert.match(text, /carry on without it/);
      assert.doesNotMatch(
        await page.$eval('.rp-ob-photo legend', (e) => e.textContent ?? ''),
        /optional/,
      );
    } finally {
      server.information.photo.policy = 'OPTIONAL';
      await ctx.close();
    }
  },
);

// ---- photograph after onboarding: My Profile, the dashboard action, replacement, consent and outages ----

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAABlklEQVR4nBXR4RiFMQiG4Q9hCEMIYQghhDCEEIbwIIQQQgghDOHs9Lu7662+72N8zA/5WB/6YR/7wz/OBx/xkR/10R/34/sGYzAHMlgDHdhgD3xwBgxikIMa9OCOByZjMicyWROd2GRPfHImTGKSk5r05M4HhCFMQYQlqGDCFlw4AkIIKZTQwpUHFmMxF7JYC13YYi98cRYsYpGLWvTirgeUoUxFlKWoYspWXDkKSiiplNLK1QeMYUxDjGWoYcY23DgGRhhplNHGtQc2YzM3slkb3dhmb3xzNmxik5va9ObuB5zhTEec5ahjznbcOQ5OOOmU0871Bw7jMA9yWAc92GEf/HAOHOKQhzr04Z4H/s95534HfCd5S77YL8gb/Zr/FZBQ0HDf679gBDOQYAUaWLADD0782yPIoIIObjyQjGQmkqxEE0t24snJ//BIMqmkk5sPFKOYhRSr0MKKXXhx6h8liiyq6OLWA81oZiPNarSxZjfenP4Hjyabarq5/cBlXOZFLuuiF7vsi1/O/a8Zl7zUpS/38gNq4ZAQG74ASAAAAABJRU5ErkJggg==',
  'base64',
);
async function photoFile() {
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const file = join(mkdtempSync(join(tmpdir(), 'nook-photo-')), 'me.png');
  writeFileSync(file, PNG);
  return file;
}
/** A signed-in resident whose onboarding is long finished: the wizard must never appear. */
async function openFinished(policy: 'OFF' | 'OPTIONAL' | 'REQUIRED', hash: string) {
  reset();
  server.behavior.onboardingRequired = false;
  server.behavior.photoStorageDown = false;
  server.behavior.photoReplaceLocked = false;
  server.onboarding.completedAt = new Date().toISOString();
  server.information.photo.policy = policy;
  const opened = await open();
  await opened.page.goto(server.url + '/' + hash);
  return opened;
}
const text = (page: Page, selector: string) =>
  page.$eval(selector, (e) => e.textContent ?? '').catch(() => '');
const waitFor = (page: Page, selector: string, pattern: RegExp) =>
  page.waitForFunction(
    (sel, source) => new RegExp(source).test(document.querySelector(sel)?.textContent ?? ''),
    {},
    selector,
    pattern.source,
  );
/** Replaces the saved photograph and waits for the preview of the new one. */
const replacePhoto = async (page: Page, file: string) => {
  const before = await page.$eval('.rp-ob-photo__avatar img', (e) => e.getAttribute('src'));
  await choosePhoto(page, file);
  // Record what the resident sees after the editor: the saved photo and its buttons must not drop out and come back.
  await page.evaluate(() => {
    const seen: boolean[] = ((window as unknown as { seen: boolean[] }).seen = []);
    new MutationObserver(() => {
      if (!document.querySelector('.rp-ob-photo__crop'))
        seen.push(!!document.querySelector('.rp-ob-photo__actions .rp-btn--ghost'));
    }).observe(document.body, { childList: true, subtree: true });
  });
  await page.click('.rp-sheet .rp-btn--primary');
  await page.waitForFunction(
    (old) => {
      const src = document.querySelector('.rp-ob-photo__avatar img')?.getAttribute('src');
      return !!src && src !== old;
    },
    {},
    before,
  );
  await page.waitForNetworkIdle({ idleTime: 250 });
  assert.equal(
    await page.evaluate(() => (window as unknown as { seen: boolean[] }).seen.includes(false)),
    false,
    'the remove button never disappears during a replace',
  );
};

const upload = async (page: Page, file: string) => {
  await choosePhoto(page, file);
  await page.click('.rp-sheet .rp-btn--primary');
};

test(
  'photo after onboarding: a REQUIRED hostel shows a dashboard action; adding it on Profile clears it, with no wizard',
  { skip },
  async () => {
    const png = await photoFile();
    const { page, ctx } = await openFinished('REQUIRED', '#/');
    try {
      await waitFor(page, '.rp-attn__item[href="#/profile"]', /Your hostel needs a photo of you/);
      assert.equal(await page.$('#onboarding-title'), null, 'onboarding is not repeated');
      const link = await page.$eval('.rp-attn__item[href="#/profile"]', (a) =>
        a.getAttribute('href'),
      );
      assert.equal(link, '#/profile');
      await page.click('.rp-attn__item[href="#/profile"]');
      await page.waitForSelector('.rp-ob-photo');
      await waitFor(page, 'main', /Your hostel needs a photo of you\. Please add one below/);
      assert.equal(await page.$('.rp-ob-photo__actions .rp-btn--ghost'), null, 'cannot be removed');
      await upload(page, png);
      await page.waitForSelector('.rp-ob-photo__avatar img');
      assert.equal(server.photoRequests.length, 1);
      await page.waitForFunction(
        () => !/Please add one below/.test(document.querySelector('main')?.textContent ?? ''),
      );
      // The dashboard no longer asks.
      await page.goto(server.url + '/#/');
      await page.waitForSelector('.rp-page, main');
      await new Promise((r) => setTimeout(r, 400));
      assert.equal(await page.$('.rp-attn__item[href="#/profile"]'), null);
      // Replacement is offered, removal is not.
      await page.goto(server.url + '/#/profile');
      await page.waitForSelector('.rp-ob-photo__avatar img');
      assert.match(await text(page, '.rp-ob-photo'), /Replace/);
      assert.equal(await page.$('.rp-ob-photo__actions .rp-btn--ghost'), null);
      assert.equal(server.information.photo.present, true);
    } finally {
      await ctx.close();
    }
  },
);

test(
  'photo after onboarding: an OPTIONAL hostel is never nagged, and the resident can add, replace and remove',
  { skip },
  async () => {
    const png = await photoFile();
    const { page, ctx } = await openFinished('OPTIONAL', '#/');
    try {
      await new Promise((r) => setTimeout(r, 500));
      assert.equal(
        await page.$('.rp-attn__item[href="#/profile"]'),
        null,
        'no dashboard photo action when optional',
      );
      await page.goto(server.url + '/#/profile');
      await page.waitForSelector('.rp-ob-photo');
      assert.match(await text(page, '.rp-ob-photo legend'), /optional/i);
      await upload(page, png);
      await page.waitForSelector('.rp-ob-photo__avatar img');
      await replacePhoto(page, png);
      assert.equal(server.photoRequests.length, 2, 'replaced, not duplicated');
      await page.click('.rp-ob-photo__actions .rp-btn--ghost');
      await page.waitForFunction(() => !document.querySelector('.rp-ob-photo__avatar img'));
      assert.equal(server.information.photo.present, false);
    } finally {
      await ctx.close();
    }
  },
);

test(
  'photo after onboarding: once management has verified the details, replacing goes through a request',
  { skip },
  async () => {
    const png = await photoFile();
    const { page, ctx } = await openFinished('REQUIRED', '#/profile');
    try {
      await page.waitForSelector('.rp-ob-photo');
      await upload(page, png);
      await page.waitForSelector('.rp-ob-photo__avatar img');
      server.behavior.photoReplaceLocked = true;
      await page.reload();
      await page.waitForSelector('.rp-ob-photo__avatar img');
      assert.equal(
        await page.$eval('.rp-ob-photo', (e) => (e as HTMLFieldSetElement).disabled),
        true,
      );
      await waitFor(page, 'main', /changes through a request/);
      assert.match(await text(page, 'main'), /Ask for a correction/);
    } finally {
      await ctx.close();
    }
  },
);

test(
  'photo after onboarding: a resident under 18 cannot add one until management records consent',
  { skip },
  async () => {
    const png = await photoFile();
    const { page, ctx } = await openFinished('REQUIRED', '#/');
    try {
      server.information.minor = true;
      server.information.photo.guardianConsentRecorded = false;
      await page.reload();
      await waitFor(
        page,
        '.rp-banner--info',
        /once your hostel has recorded your parent or guardian/,
      );
      assert.equal(
        await page.$('.rp-attn__item[href="#/profile"]'),
        null,
        'not told to do what they cannot',
      );
      await page.goto(server.url + '/#/profile');
      await waitFor(page, 'main', /Because you are under 18/);
      assert.equal(
        await page.$('.rp-ob-photo'),
        null,
        'no upload control while consent is missing',
      );
      assert.equal(
        await page.$('.rp-ob-photo input[type=checkbox]'),
        null,
        'no self-declared consent',
      );
      assert.equal(server.photoRequests.length, 0);
      // Management records consent: the action appears and the upload works.
      server.information.photo.guardianConsentRecorded = true;
      await page.goto(server.url + '/#/');
      await page.reload();
      await waitFor(page, '.rp-attn__item[href="#/profile"]', /Your hostel needs a photo of you/);
      await page.goto(server.url + '/#/profile');
      await page.waitForSelector('.rp-ob-photo');
      await upload(page, png);
      await page.waitForSelector('.rp-ob-photo__avatar img');
      assert.equal(server.photoRequests.length, 1);
    } finally {
      server.information.minor = false;
      await ctx.close();
    }
  },
);

test(
  'photo after onboarding: when storage is unavailable the resident gets retry advice, can leave it for now, and can retry',
  { skip },
  async () => {
    const png = await photoFile();
    const { page, ctx } = await openFinished('REQUIRED', '#/profile');
    try {
      await page.waitForSelector('.rp-ob-photo');
      server.behavior.photoStorageDown = true;
      await upload(page, png);
      await waitFor(page, '.rp-ob-field__err', /try again in a few minutes/);
      assert.match(await text(page, '.rp-ob-field__err'), /add it from Profile/);
      assert.equal(server.photoRequests.length, 0, 'nothing was saved');
      assert.equal(server.information.photo.present, false);
      // Not now: back to the picker, still pending, nothing is blocked.
      await page.evaluate(() => {
        const b = [...document.querySelectorAll('.rp-ob-field__err button')].find(
          (x) => x.textContent === 'Not now',
        ) as HTMLButtonElement;
        b.click();
      });
      await page.waitForFunction(() => !document.querySelector('.rp-ob-field__err'));
      assert.match(await text(page, 'main'), /Your hostel needs a photo of you/);
      assert.equal(await page.$('#onboarding-title'), null);
      // Storage recovers; the same screen works.
      server.behavior.photoStorageDown = false;
      await upload(page, png);
      await page.waitForSelector('.rp-ob-photo__avatar img');
      assert.equal(server.photoRequests.length, 1);
    } finally {
      server.behavior.photoStorageDown = false;
      await ctx.close();
    }
  },
);

test('photo: replacing it during onboarding shows the new one', { skip }, async () => {
  const png = await photoFile();
  const { page, ctx } = await openAt(2);
  try {
    await page.goto(server.url);
    await at(page, 'Complete your information.');
    await upload(page, png);
    await page.waitForSelector('.rp-ob-photo__avatar img');
    await replacePhoto(page, png);
  } finally {
    await ctx.close();
  }
});
