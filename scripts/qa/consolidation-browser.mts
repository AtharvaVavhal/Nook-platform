/* eslint-disable @typescript-eslint/no-explicit-any -- browser DOM handles and HTTP payloads are verified at runtime */
/** Local-only acceptance: guarded disposable PostgreSQL, real API and production frontend bundles. */
import '../../apps/api/test/integration/helpers/preflight.ts';
import assert from 'node:assert/strict';
import { createServer, request as proxyRequest } from 'node:http';
import { readFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve, extname } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import puppeteer from 'puppeteer-core';
import { AppModule } from '../../apps/api/src/app.module.js';
import { configureApp } from '../../apps/api/src/app.setup.js';
import { loadRuntimeConfig } from '../../apps/api/src/config.js';
import { PasswordHasher } from '../../apps/api/src/auth/password-hasher.js';
import {
  seedBillingOrg,
  seedStay,
} from '../../apps/api/test/integration/helpers/billing-fixtures.js';
import { withMigratorClient } from '../../apps/api/test/integration/helpers/db.js';
import { encryptSecret, totpCode } from '../../apps/api/src/platform/totp.js';
import { SMS_PROVIDER } from '../../apps/api/src/resident-auth/sms/sms.js';

const evidence = resolve(
  process.env.NOOK_CONSOLIDATION_EVIDENCE_DIR || 'docs/security-deposit/evidence/consolidation',
);
mkdirSync(evidence, { recursive: true });
Object.assign(process.env, {
  WEB_ORIGIN: 'http://localhost:5581',
  RESIDENT_WEB_ORIGIN: 'http://localhost:5582',
  PLATFORM_WEB_ORIGIN: 'http://localhost:5583',
  RESIDENT_OTP_SECRET: randomBytes(32).toString('hex'),
  RESIDENT_SMS_PROVIDER: 'mock',
  PLATFORM_MFA_KEY: randomBytes(32).toString('base64'),
  LOG_LEVEL: 'error',
});
const app = await NestFactory.create(AppModule, { logger: ['error'], abortOnError: false });
configureApp(app, loadRuntimeConfig());
await app.listen(5580, '127.0.0.1');
const servers = [];
for (const [workspace, port] of [
  ['web', 5581],
  ['resident', 5582],
  ['platform', 5583],
] as const) {
  const dist = resolve(`apps/${workspace}/dist`);
  const server = createServer((req, res) => {
    if (req.url?.startsWith('/api/')) {
      const upstream = proxyRequest(
        { host: '127.0.0.1', port: 5580, path: req.url, method: req.method, headers: req.headers },
        (response) => {
          res.writeHead(response.statusCode!, response.headers);
          response.pipe(res);
        },
      );
      upstream.on('error', () => {
        res.writeHead(502);
        res.end();
      });
      req.pipe(upstream);
      return;
    }
    const name = (req.url || '/').split('?')[0]!;
    const path = resolve(dist, '.' + name);
    if (!path.startsWith(dist + '/') && path !== dist) {
      res.writeHead(404);
      res.end();
      return;
    }
    const f = existsSync(path) && extname(path) ? path : resolve(dist, 'index.html');
    const types: Record<string, string> = {
      '.html': 'text/html',
      '.js': 'text/javascript',
      '.css': 'text/css',
      '.svg': 'image/svg+xml',
      '.png': 'image/png',
      '.webmanifest': 'application/manifest+json',
    };
    res.setHeader('Content-Type', types[extname(f)] || 'application/octet-stream');
    res.end(readFileSync(f));
  });
  await new Promise<void>((r) => server.listen(port, '127.0.0.1', r));
  servers.push(server);
}
const browser = await puppeteer.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
  args: ['--no-first-run', '--disable-gpu'],
});
const errors: string[] = [];
const pages = [];
async function page(port: number) {
  const page = await browser.newPage();
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.setViewport({ width: 1440, height: 1000 });
  await page.goto(`http://localhost:${port}`);
  pages.push(page);
  return page;
}
async function click(page: any, text: string) {
  await page.waitForFunction(
    (text: string) =>
      Array.from(document.querySelectorAll('button')).some((b) => b.textContent?.trim() === text),
    {},
    text,
  );
  await page.evaluate((text: string) => {
    const b = Array.from(document.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === text,
    );
    b?.click();
  }, text);
}
async function text(page: any, value: string) {
  try {
    await page.waitForFunction(
      (value: string) => document.body.innerText.toLowerCase().includes(value.toLowerCase()),
      { timeout: 20000 },
      value,
    );
  } catch (error) {
    console.log('Missing UI text:', value);
    console.log(
      'WAIT_DIAGNOSTICS',
      JSON.stringify(
        await page.evaluate(
          (value: string) => ({
            url: location.href,
            visibility: document.visibilityState,
            ready: document.readyState,
            matches: document.body.innerText.toLowerCase().includes(value.toLowerCase()),
            value,
          }),
          value,
        ),
      ),
    );
    console.log((await page.evaluate(() => document.body.innerText)).slice(0, 1500));
    throw error;
  }
}
async function call(page: any, path: string, body?: object, method = 'POST', platform = false) {
  return page.evaluate(
    async (path: string, body: object | undefined, method: string, platform: boolean) => {
      const prefix = platform ? '/platform' : '';
      const csrf = await fetch('/api/v1' + (platform ? '/platform/auth/csrf' : '/auth/csrf'), {
        credentials: 'include',
      }).then((r) => r.json());
      const token = csrf.data.csrfToken;
      const response = await fetch('/api/v1' + prefix + path, {
        method,
        credentials: 'include',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': token },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      return { status: response.status, body: await response.json() };
    },
    path,
    body,
    method,
    platform,
  );
}
try {
  const org = await seedBillingOrg();
  const stay = await seedStay(org, {
    price: '5000',
    name: 'Browser Acceptance',
    checkInAt: new Date(Date.now() - 86400000),
  });
  const password = randomBytes(24).toString('hex'),
    hash = await new PasswordHasher().hash(password),
    email = `browser-${org.userId}@nook.test.invalid`;
  await withMigratorClient(async (db) => {
    await db.query('UPDATE users SET login_identifier=$2,password_hash=$3 WHERE id=$1', [
      org.userId,
      email,
      hash,
    ]);
    await db.query("UPDATE properties SET name='Nook Acceptance Hostel' WHERE id=$1", [
      org.propertyId,
    ]);
  });
  const owner = await page(5581);
  const login = await call(owner, '/auth/login', { email, password });
  assert.equal(login.status, 200);
  assert.equal(
    (await call(owner, `/bookings/${stay.booking}/deposit`, { requiredAmount: '1000.00' }, 'PUT'))
      .status,
    200,
  );
  await owner.reload();
  await owner.goto(`http://localhost:5581/#bookings/${stay.booking}`);
  await text(owner, 'Security deposit');
  await click(owner, 'Record collection');
  await owner.waitForSelector('[role="dialog"] input[inputmode="decimal"]');
  await owner.type('[role="dialog"] input[inputmode="decimal"]', '500.00');
  await click(owner, 'Review');
  await click(owner, 'Confirm');
  await text(owner, 'Recorded.');
  await owner.screenshot({ path: evidence + '/owner-booking-deposit.png', fullPage: true });
  const dep = await owner.evaluate(
    async (id: string) => fetch(`/api/v1/bookings/${id}/deposit`).then((r) => r.json()),
    stay.booking,
  );
  assert.equal(dep.deposit.heldBalance, '500.00');
  const transaction = dep.deposit.transactions[0].id;
  await owner.goto(
    `http://localhost:5581/#bookings/${stay.booking}/deposit-receipt/${transaction}`,
  );
  await text(owner, 'Security deposit');
  await owner.screenshot({ path: evidence + '/deposit-receipt.png', fullPage: true });
  await owner.emulateMediaType('print');
  await owner.screenshot({ path: evidence + '/deposit-receipt-print.png', fullPage: true });
  await owner.emulateMediaType('screen');
  await owner.goto('http://localhost:5581/#finance/deposits');
  await text(owner, 'Security deposits');
  await text(owner, '500.00');
  await owner.screenshot({ path: evidence + '/owner-finance-deposits.png', fullPage: true });
  const phone = '+919' + String(Math.floor(Math.random() * 1e9)).padStart(9, '0');
  assert.equal(
    (await call(owner, '/resident-accounts', { residentId: stay.resident, phone })).status,
    201,
  );
  const resident = await page(5582);
  await resident.evaluate(
    async (phone: string) =>
      fetch('/api/v1/resident-auth/otp/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone }),
      }),
    phone,
  );
  const code = app.get(SMS_PROVIDER).lastCodeFor(phone);
  await resident.evaluate(
    async (phone: string, code: string) =>
      fetch('/api/v1/resident-auth/otp/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ phone, code }),
      }),
    phone,
    code,
  );
  await resident.reload();
  await resident.goto('http://localhost:5582/#/deposits');
  await text(resident, 'Currently held');
  await text(resident, '500');
  await resident.screenshot({ path: evidence + '/resident-deposit.png', fullPage: true });
  await resident.goto('http://localhost:5582/#/vacating-notice');
  await text(resident, 'Submit Vacating Notice');
  await resident.select('#booking-select', stay.booking);
  const departure = new Date(Date.now() + 330 * 60000 + 30 * 86400000).toISOString().slice(0, 10);
  // React date controls need the native setter to generate a recognized input change.
  await resident.evaluate((value: string) => {
    const el = document.querySelector('#departure-date')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }, departure);
  await click(resident, 'Submit notice');
  await text(resident, 'Notice completes');
  await resident.screenshot({ path: evidence + '/resident-notice.png', fullPage: true });
  await resident.setViewport({ width: 390, height: 844 });
  await resident.screenshot({ path: evidence + '/resident-notice-mobile.png', fullPage: true });
  // Return to the owner tab: requestAnimationFrame polling is paused in Chrome's hidden tabs.
  // The owner page can already contain the correct notice while its background wait never runs.
  await owner.bringToFront();
  assert.equal(await owner.evaluate(() => document.visibilityState), 'visible');
  await owner.goto('http://localhost:5581/#vacating-notices');
  await text(owner, 'Browser Acceptance');
  const noticeRow = await owner.evaluate(
    (booking: string) =>
      Array.from(document.querySelectorAll('tbody tr')).find((row) =>
        row.textContent?.includes(booking.slice(0, 8)),
      )?.textContent,
    stay.booking,
  );
  assert.ok(noticeRow?.includes('Browser Acceptance Resident'));
  assert.ok(noticeRow.includes('Approved'));
  assert.ok(noticeRow.includes(departure));
  assert.ok(
    noticeRow.includes(new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10)),
    'owner submission date must use the India calendar',
  );
  await owner.screenshot({ path: evidence + '/owner-notices.png', fullPage: true });
  await owner.goto('http://localhost:5581/#designer');
  await text(owner, 'Studio');
  await owner.screenshot({ path: evidence + '/nook-studio.png', fullPage: true });
  const adminId = randomUUID(),
    secret = randomBytes(20),
    adminEmail = `browser-admin-${adminId}@nook.test.invalid`;
  await withMigratorClient((db) =>
    db.query(
      'INSERT INTO platform_admins(id,email,display_name,password_hash,password_change_required,totp_secret_enc,totp_enrolled_at) VALUES($1,$2,$3,$4,false,$5,now())',
      [
        adminId,
        adminEmail,
        'Acceptance Administrator',
        hash,
        encryptSecret(secret, Buffer.from(process.env.PLATFORM_MFA_KEY!, 'base64'), adminId),
      ],
    ),
  );
  const admin = await page(5583);
  assert.equal(
    (await call(admin, '/auth/login', { email: adminEmail, password }, 'POST', true)).status,
    200,
  );
  assert.equal(
    (
      await call(
        admin,
        '/auth/mfa/verify',
        { code: totpCode(secret, Math.floor(Date.now() / 30000)) },
        'POST',
        true,
      )
    ).status,
    200,
  );
  await admin.reload();
  await text(admin, 'Hostels');
  await admin.screenshot({ path: evidence + '/superadmin-hostels.png', fullPage: true });
  assert.deepEqual(errors, []);
  writeFileSync(
    evidence + '/result.json',
    JSON.stringify(
      {
        status: 'PASS',
        liveBackend: true,
        ownerCollectionUi: true,
        residentNoticeUi: true,
        depositReceipt: true,
        studio: true,
        superadminMfa: true,
        screenshots: 10,
        consoleErrors: errors,
      },
      null,
      2,
    ),
  );
  console.log('LOCAL_BROWSER_ACCEPTANCE_PASS');
} finally {
  await browser.close();
  for (const s of servers) await new Promise<void>((r) => s.close(() => r()));
  await app.close();
}
