// Settings → Property address: owner only, off unless the build switches it on, and honest about every failure.
// Synthetic data only. Set NOOK_SCREENSHOTS to a folder to keep pictures of the states.
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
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
const shots = process.env.NOOK_SCREENSHOTS;
const NORTH = '11111111-1111-4111-8111-111111111111';
const SOUTH = '22222222-2222-4222-8222-222222222222';

const saved = {
  displayName: null,
  addressLine1: '45 Sample Road',
  addressLine2: null,
  city: 'Nashik',
  state: 'Maharashtra',
  pinCode: '422001',
  contactPhone: '02535550100',
  updatedAt: '2027-01-01T00:00:00.000Z',
};
let mode: {
  role: 'OWNER' | 'PROPERTY_MANAGER';
  properties: number;
  load: 'ok' | 'fail';
  save: 'ok' | 'field' | 'fail';
};

const property = (id: string, code: string, name: string) => ({
  id,
  code,
  name,
  archivedAt: null,
  createdAt: '2027-01-01T00:00:00.000Z',
  updatedAt: '2027-01-01T00:00:00.000Z',
});
const view = (id: string, profile: unknown) => ({
  body: {
    data: {
      propertyId: id,
      propertyName: id === NORTH ? 'Sample House North' : 'Sample House South',
      complete: profile !== null,
      profile,
    },
  },
});

const api: Api = ({ path, method, body }) => {
  if (path === '/auth/me')
    return {
      body: {
        data: {
          user: {
            id: 'user-1',
            displayName: 'Test User',
            organization: { id: 'org-1', name: 'Test Hostel' },
            role: mode.role,
            passwordChangeRequired: false,
          },
        },
      },
    };
  if (path === '/properties')
    return {
      body: {
        data: [
          property(NORTH, 'N1', 'Sample House North'),
          property(SOUTH, 'S1', 'Sample House South'),
        ].slice(0, mode.properties),
      },
    };
  const id = /^\/properties\/([^/]+)\/profile$/.exec(path)?.[1];
  if (!id) return undefined;
  if (method === 'GET') {
    if (mode.load === 'fail') return { status: 404, body: { code: 'NOT_FOUND' } };
    return view(id, id === SOUTH ? saved : null);
  }
  if (mode.save === 'field')
    return {
      status: 400,
      body: { code: 'INVALID_INPUT', details: [{ field: 'city', code: 'TOO_SHORT' }] },
    };
  if (mode.save === 'fail') return { status: 500, body: { message: 'Internal server error' } };
  return view(id, { ...(body as object), updatedAt: saved.updatedAt });
};

let browser: Browser;
let server: Awaited<ReturnType<typeof serve>>;
let off: Awaited<ReturnType<typeof serve>>;
const built: string[] = [];

before(async () => {
  if (!chrome) return;
  built.push(buildProduction({ VITE_PROPERTY_PROFILE: '1' }), buildProduction());
  server = await serve(built[0]!, api);
  off = await serve(built[1]!, api);
  browser = await launch(chrome);
  if (shots) mkdirSync(shots, { recursive: true });
});
beforeEach(() => {
  mode = { role: 'OWNER', properties: 2, load: 'ok', save: 'ok' };
  if (server) server.calls.length = 0;
  if (off) off.calls.length = 0;
});
after(async () => {
  await browser?.close();
  await server?.close();
  await off?.close();
  for (const dir of built) rmSync(dir, { recursive: true, force: true });
});

const HASH = '#settings/property-profile';
async function open(viewport: (typeof VIEWPORTS)[number], base = server.url) {
  const page = await browser.newPage();
  await page.setViewport({ width: viewport.width, height: viewport.height });
  await page.goto(base + HASH, { waitUntil: 'networkidle0' });
  return page;
}
const shows = (page: Page, needle: string) =>
  page.waitForFunction((t) => document.body.innerText.includes(t), {}, needle);
const text = (page: Page) => page.evaluate(() => document.body.innerText);
const puts = () => server.calls.filter((c) => c.method === 'PUT');
const fits = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
const value = (page: Page, name: string) =>
  page.$eval(`input[name="${name}"]`, (el) => (el as HTMLInputElement).value);
const fill = async (page: Page, fields: Record<string, string>) => {
  for (const [name, entry] of Object.entries(fields))
    await page.type(`input[name="${name}"]`, entry);
};
const save = (page: Page) => page.click('.ops-form button[type="submit"]');
const shot = async (page: Page, name: string) => {
  // A full-page capture brings the off-screen skip link into the picture.
  if (shots) await page.addStyleTag({ content: 'a[href="#main"] { visibility: hidden; }' });
  if (shots)
    await page.screenshot({ path: join(shots, `${name}.png`) as `${string}.png`, fullPage: true });
};
const valid = {
  addressLine1: '12 Test Lane',
  city: 'Pune',
  state: 'Maharashtra',
  pinCode: '411 001',
  contactPhone: '020 5555 0100',
};

for (const viewport of VIEWPORTS) {
  test(
    `${viewport.name}: an incomplete profile is filled in and saved`,
    { skip: !chrome },
    async () => {
      const page = await open(viewport);
      await shows(page, 'Incomplete');
      await shows(page, 'Sample House North');
      await shot(page, `${viewport.name}-1-incomplete`);

      await save(page);
      await shows(page, 'Address line 1 is required.');
      assert.equal(puts().length, 0, 'nothing is sent while a field is wrong');
      await page.waitForFunction(
        () => document.activeElement?.getAttribute('name') === 'addressLine1',
      );
      assert.ok(await fits(page));
      await shot(page, `${viewport.name}-2-validation`);

      await fill(page, valid);
      await save(page);
      await shows(page, 'Saved.');
      await shows(page, 'Address and reception number are saved.');
      assert.equal(puts().length, 1);
      assert.equal(puts()[0]!.path, `/properties/${NORTH}/profile`);
      assert.equal(puts()[0]!.csrf, 'test-csrf');
      assert.deepEqual(puts()[0]!.body, {
        displayName: null,
        addressLine1: '12 Test Lane',
        addressLine2: null,
        city: 'Pune',
        state: 'Maharashtra',
        pinCode: '411001',
        contactPhone: '02055550100',
      });
      assert.equal(await value(page, 'pinCode'), '411001', 'the saved form shows what was stored');
      assert.ok(await fits(page));
      await shot(page, `${viewport.name}-3-saved`);
      await page.close();
    },
  );
}

test(
  'choosing another property never discards typing silently or mixes addresses',
  { skip: !chrome },
  async () => {
    const page = await open(VIEWPORTS[0]);
    await shows(page, 'Incomplete');
    await fill(page, { city: 'Typed' });
    let asked = 0;
    page.on('dialog', (dialog) => {
      asked += 1;
      void (asked === 1 ? dialog.dismiss() : dialog.accept());
    });
    await page.select('.ops-form select', SOUTH);
    assert.equal(asked, 1);
    assert.equal(await value(page, 'city'), 'Typed', 'kept when the owner says no');
    await page.select('.ops-form select', SOUTH);
    await shows(page, 'Address and reception number are saved.');
    assert.equal(await value(page, 'city'), 'Nashik');
    assert.equal(await value(page, 'addressLine1'), '45 Sample Road');
    await page.close();
  },
);

test(
  'the API refusal is shown on its field, and a server fault keeps the typing',
  { skip: !chrome },
  async () => {
    mode.save = 'field';
    const page = await open(VIEWPORTS[0]);
    await shows(page, 'Incomplete');
    await fill(page, valid);
    await save(page);
    await shows(page, 'City needs at least 2 characters.');
    await shows(page, 'The address was not saved.');
    await page.waitForFunction(() => document.activeElement?.getAttribute('name') === 'city');

    mode.save = 'fail';
    await save(page);
    await page.waitForFunction(() => !document.body.innerText.includes('City needs'));
    await page.waitForSelector('.ops-form [role="alert"]');
    assert.doesNotMatch(await text(page), /Saved\.|Internal server error/);
    assert.equal(await value(page, 'city'), 'Pune');
    await shot(page, 'desktop-4-save-failed');
    await page.close();
  },
);

test('a failed load offers a retry and shows no empty form', { skip: !chrome }, async () => {
  mode.load = 'fail';
  const page = await open(VIEWPORTS[0]);
  await shows(page, 'Try again');
  assert.equal(await page.$('input[name="city"]'), null);
  await shot(page, 'desktop-5-load-failed');
  mode.load = 'ok';
  await page.click('.fin-state-error button');
  await page.waitForSelector('input[name="city"]');
  await page.close();
});

test('with no property there is nothing to fill in', { skip: !chrome }, async () => {
  mode.properties = 0;
  const page = await open(VIEWPORTS[0]);
  await shows(page, 'No properties yet');
  assert.equal(await page.$('input[name="city"]'), null);
  await page.close();
});

const refused = async (page: Page, calls: ReadonlyArray<{ path: string }>) => {
  await shows(page, 'Organization profile');
  assert.equal(await page.$('a[href="#settings/property-profile"]'), null);
  assert.deepEqual(
    calls.filter((c) => c.path.endsWith('/profile')),
    [],
  );
  await page.close();
};

test('a manager gets no tab, no screen and no request', { skip: !chrome }, async () => {
  mode.role = 'PROPERTY_MANAGER';
  await refused(await open(VIEWPORTS[0]), server.calls);
});

test(
  'a build that does not switch it on has no trace of the screen',
  { skip: !chrome },
  async () => {
    await refused(await open(VIEWPORTS[0], off.url), off.calls);
  },
);
