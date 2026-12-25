// An open-ended booking has no end date: it is never "past booking end", offers no extension, and the resident can
// still be checked out. Dated bookings behave as before. Rendered from the production bundle.
import { after, before, test } from 'node:test';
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
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const STAYS = [
  { n: 1, name: 'Open', endDate: null },
  { n: 2, name: 'Overdue', endDate: '2000-01-01T00:00:00.000Z' },
  { n: 3, name: 'Future', endDate: '2099-01-01T00:00:00.000Z' },
];

function stay({ n, name, endDate }: (typeof STAYS)[number], checkedOutAt?: string) {
  return {
    id: id(n),
    admissionId: id(100 + n),
    residentId: id(200 + n),
    bedId: id(300 + n),
    bookingId: id(400 + n),
    checkInAt: '2000-01-01T06:00:00.000Z',
    status: checkedOutAt ? 'CHECKED_OUT' : 'ACTIVE',
    resident: { firstName: name, lastName: 'Resident' },
    bed: { label: `B${n}`, room: { label: '101' } },
    booking: {
      id: id(400 + n),
      startDate: '2000-01-01T00:00:00.000Z',
      endDate,
      status: 'CONFIRMED',
    },
    admission: { id: id(100 + n), status: 'ADMITTED', admissionDate: '2000-01-01T00:00:00.000Z' },
    checkOut: checkedOutAt ? { checkOutAt: checkedOutAt } : null,
  };
}

const checkedOut = new Map<string, string>();

const api: Api = ({ method, path, body }) => {
  if (path.startsWith('/check-ins/occupancy'))
    return {
      body: {
        activeCheckIns: 3,
        occupiedBeds: 3,
        totalBeds: 4,
        occupiedBedIds: [],
        overstayCount: 0,
        overstays: [],
      },
    };
  const found = STAYS.find((s) => path.startsWith(`/check-ins/${id(s.n)}`));
  if (found && method === 'POST' && path.endsWith('/check-out')) {
    checkedOut.set(id(found.n), (body as { checkOutAt: string }).checkOutAt);
    return { status: 201, body: { id: id(900) } };
  }
  if (found) return { body: stay(found, checkedOut.get(id(found.n))) };
  if (path.startsWith('/check-ins?'))
    return {
      body: { items: STAYS.map((s) => stay(s)), total: 3, page: 1, limit: 20, totalPages: 1 },
    };
  const deposit = /^\/bookings\/([^/]+)\/deposit$/.exec(path);
  if (deposit)
    return {
      body: {
        bookingId: deposit[1],
        hostelName: 'Test Hostel',
        residentName: 'Test Resident',
        bookingStatus: 'CONFIRMED',
        settlementStatus: null,
        collectionAllowed: false,
        deposit: null,
      },
    };
  return undefined;
};

let browser: Browser;
let server: Awaited<ReturnType<typeof serve>>;

before(async () => {
  if (!chrome) return;
  server = await serve(buildProduction(), api);
  browser = await launch(chrome);
});
after(async () => {
  await browser?.close();
  await server?.close();
});

async function open(hash: string, viewport: (typeof VIEWPORTS)[number]) {
  const page = await browser.newPage();
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.setViewport({ width: viewport.width, height: viewport.height });
  await page.goto(server.url + hash, { waitUntil: 'networkidle0' });
  return { page, errors };
}

const text = (page: Page) => page.$eval('#main', (el) => (el as HTMLElement).innerText);
const noSidewaysScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

for (const viewport of VIEWPORTS) {
  test(
    `${viewport.name}: only a dated, ended booking is marked past its end`,
    {
      skip: !chrome,
    },
    async () => {
      const { page, errors } = await open('#check-ins', viewport);
      const rows = await page.$$eval('tbody tr', (all) =>
        all.map((row) => (row as HTMLElement).innerText),
      );
      assert.equal(rows.length, 3);
      assert.doesNotMatch(rows[0]!, /Past booking end/i);
      assert.match(rows[1]!, /Past booking end/i);
      assert.doesNotMatch(rows[2]!, /Past booking end/i);
      assert.ok(await noSidewaysScroll(page));
      assert.deepEqual(errors, []);
      await page.close();
    },
  );

  test(
    `${viewport.name}: an open-ended stay opens without an extension form and checks out`,
    {
      skip: !chrome,
    },
    async () => {
      checkedOut.clear();
      server.calls.length = 0;
      const { page, errors } = await open(`#check-ins/${id(1)}`, viewport);
      const before = await text(page);
      assert.match(before, /Stay of Open Resident/);
      assert.match(before, /to Open-ended/);
      assert.doesNotMatch(before, /Past the booking end date|Extend booking|1970|null/);
      assert.ok(await noSidewaysScroll(page));

      page.on('dialog', (dialog) => void dialog.accept());
      await page.locator('::-p-text(Check out resident)').click();
      await page.waitForFunction(() => document.body.innerText.includes('Resident checked out.'));

      const writes = server.calls.filter((c) => c.method !== 'GET');
      assert.deepEqual(
        writes.map((c) => `${c.method} ${c.path}`),
        [`POST /check-ins/${id(1)}/check-out`],
      );
      assert.equal(writes[0]!.csrf, 'test-csrf');
      // No end date is invented anywhere: check-out sends its own time, and no booking is changed.
      assert.deepEqual(Object.keys(writes[0]!.body as object).sort(), [
        'checkOutAt',
        'notes',
        'reason',
      ]);
      assert.deepEqual(errors, []);
      await page.close();
    },
  );

  test(
    `${viewport.name}: an ended dated booking still offers the extension`,
    {
      skip: !chrome,
    },
    async () => {
      checkedOut.clear();
      const { page, errors } = await open(`#check-ins/${id(2)}`, viewport);
      assert.match(await text(page), /Past the booking end date/);
      assert.equal(
        await page.$eval('input[type="date"]', (el) => el.getAttribute('min')),
        '2000-01-01',
      );
      assert.match(await text(page), /Check out resident/);
      assert.deepEqual(errors, []);
      await page.close();
    },
  );

  test(
    `${viewport.name}: a future dated booking offers no extension`,
    {
      skip: !chrome,
    },
    async () => {
      checkedOut.clear();
      const { page, errors } = await open(`#check-ins/${id(3)}`, viewport);
      assert.match(await text(page), /Check out resident/);
      assert.doesNotMatch(await text(page), /Past the booking end date/);
      assert.deepEqual(errors, []);
      await page.close();
    },
  );
}
