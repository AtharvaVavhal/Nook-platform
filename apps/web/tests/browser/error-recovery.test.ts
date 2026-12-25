// A screen that fails to render shows a recovery screen: navigation keeps working, nothing about the error or the
// records is shown, and the owner can retry or go to the dashboard. The failure is forced with a malformed API answer.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import type { Browser, Page } from 'puppeteer-core';
import {
  buildProduction,
  findChrome,
  launch,
  serve,
  VIEWPORTS,
  type Api,
} from '../helpers/browser';

const chrome = findChrome();
const PRIVATE = 'Synthetic-Resident-9876500000';

let broken = { agreements: true, properties: false, session: false };

const api: Api = ({ path }) => {
  if (path === '/auth/me' && broken.session)
    return { body: { data: { user: { id: 'u', role: 'OWNER', displayName: PRIVATE } } } };
  // Not the shape the screen expects, so rendering it throws.
  if (path === '/agreements/tracker')
    return {
      body: broken.agreements
        ? { note: PRIVATE }
        : {
            hasApprovedTemplate: false,
            summary: {
              total: 0,
              accepted: 0,
              waiting: 0,
              notIssued: 0,
              blocked: 0,
              needsReview: 0,
            },
            rows: [],
          },
    };
  if (path === '/agreements/templates')
    return { body: { templates: [], seedText: [], placeholders: [] } };
  if (path === '/properties') return { body: { data: broken.properties ? [null] : [] } };
  if (path.startsWith('/enquiries'))
    return { body: { items: [], total: 0, page: 1, limit: 20, totalPages: 0 } };
  return undefined;
};

let browser: Browser;
let server: Awaited<ReturnType<typeof serve>>;

before(async () => {
  if (!chrome) return;
  server = await serve(buildProduction(), api);
  browser = await launch(chrome);
});
beforeEach(() => {
  broken = { agreements: true, properties: false, session: false };
});
after(async () => {
  await browser?.close();
  await server?.close();
});

async function open(hash: string, viewport: (typeof VIEWPORTS)[number]) {
  const page = await browser.newPage();
  const logged: string[] = [];
  page.on('console', (m) => logged.push(m.text()));
  await page.setViewport({ width: viewport.width, height: viewport.height });
  await page.goto(server.url + hash, { waitUntil: 'networkidle0' });
  return { page, logged };
}

const text = (page: Page) => page.evaluate(() => document.body.innerText);
const shows = (page: Page, needle: string) =>
  page.waitForFunction((t) => document.body.innerText.includes(t), {}, needle);
const FALLBACK = 'This screen could not be shown';
const LEAK = /TypeError|Cannot read|undefined|\bat \w+|\.js:\d+|Synthetic-Resident|9876500000/;

async function fallbackIsSafe(page: Page) {
  await shows(page, FALLBACK);
  assert.doesNotMatch(await page.$eval('[role="alert"]', (el) => el.textContent ?? ''), LEAK);
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  );
}

async function navigate(page: Page, viewport: (typeof VIEWPORTS)[number], label: string) {
  if (viewport.name === 'mobile') await page.locator('.mobile-menu').click();
  await page.locator(`.sidebar nav ::-p-text(${label})`).click();
}

for (const viewport of VIEWPORTS) {
  test(
    `${viewport.name}: the failure is contained, private and navigable`,
    {
      skip: !chrome,
    },
    async () => {
      const { page, logged } = await open('#agreements', viewport);
      await fallbackIsSafe(page);
      assert.ok(await page.$('.sidebar'), 'navigation stays');
      assert.match(await text(page), /Sign out/i);
      assert.ok(logged.some((line) => line.includes('Nook: a screen failed to render.')));
      for (const line of logged)
        assert.doesNotMatch(line, /Cannot read|Synthetic-Resident|\.js:\d+/);

      await navigate(page, viewport, 'Enquiries');
      await shows(page, 'No enquiries');
      assert.doesNotMatch(await text(page), new RegExp(FALLBACK));

      // Coming back to the broken screen shows the recovery screen again, not a blank page.
      await navigate(page, viewport, 'Agreements');
      await fallbackIsSafe(page);
      await page.close();
    },
  );

  test(
    `${viewport.name}: try again renders the screen once the cause is gone`,
    {
      skip: !chrome,
    },
    async () => {
      const { page } = await open('#agreements', viewport);
      await fallbackIsSafe(page);
      await page.locator('button::-p-text(Try again)').click();
      await fallbackIsSafe(page);
      broken.agreements = false;
      await page.locator('button::-p-text(Try again)').click();
      await shows(page, 'Agreement wording');
      assert.doesNotMatch(await text(page), new RegExp(FALLBACK));
      await page.close();
    },
  );

  test(
    `${viewport.name}: go to dashboard leaves the failed screen, and retries a failed dashboard`,
    {
      skip: !chrome,
    },
    async () => {
      const { page } = await open('#agreements', viewport);
      await fallbackIsSafe(page);
      await page.locator('::-p-text(Go to dashboard)').click();
      await shows(page, 'No properties yet');
      await page.close();

      broken.properties = true;
      const dashboard = await open('#overview', viewport);
      await fallbackIsSafe(dashboard.page);
      broken.properties = false;
      await dashboard.page.locator('::-p-text(Go to dashboard)').click();
      await shows(dashboard.page, 'No properties yet');
      await dashboard.page.close();
    },
  );

  test(
    `${viewport.name}: a failure of the shell itself still shows the recovery screen`,
    {
      skip: !chrome,
    },
    async () => {
      broken.session = true;
      const { page } = await open('#overview', viewport);
      await fallbackIsSafe(page);
      broken.session = false;
      await page.locator('button::-p-text(Try again)').click();
      await shows(page, 'No properties yet');
      await page.close();
    },
  );
}
