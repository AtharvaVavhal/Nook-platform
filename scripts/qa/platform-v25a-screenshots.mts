/* eslint-disable @typescript-eslint/no-explicit-any -- browser handles and Prisma-free SQL fixtures */
/**
 * Local-only: the real API, the production admin bundle behind the admin app's own Content-Security-Policy, a real browser
 * and a real sign-in (password, then a TOTP code typed into the form). Needs a SCRATCH database that holds nothing real.
 *   SHOT_DATABASE_URL (runtime role) and SHOT_MIGRATOR_URL must point at 127.0.0.1 and a database named nook_shots.
 *   SHOT_OUT is the output folder. Build first: npm run build --workspace @nook/platform
 */
import assert from 'node:assert/strict';
import { createServer, request as proxyRequest } from 'node:http';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import pg from 'pg';
import puppeteer from 'puppeteer-core';
import { AppModule } from '../../apps/api/src/app.module.js';
import { configureApp } from '../../apps/api/src/app.setup.js';
import { loadRuntimeConfig } from '../../apps/api/src/config.js';
import { PasswordHasher } from '../../apps/api/src/auth/password-hasher.js';
import { encryptSecret, totpCode } from '../../apps/api/src/platform/totp.js';

const runtimeUrl = process.env.SHOT_DATABASE_URL ?? '';
const migratorUrl = process.env.SHOT_MIGRATOR_URL ?? '';
for (const url of [runtimeUrl, migratorUrl]) {
  const parsed = new URL(url);
  assert.ok(
    parsed.hostname === '127.0.0.1' && parsed.pathname === '/nook_shots',
    'refusing: this script only runs against the scratch database nook_shots on 127.0.0.1',
  );
}
const out = resolve(process.env.SHOT_OUT ?? 'platform-shots');
mkdirSync(out, { recursive: true });
const ADMIN = 'http://localhost:5593';
Object.assign(process.env, {
  APP_ENV: 'test',
  DATABASE_URL: runtimeUrl,
  WEB_ORIGIN: 'http://localhost:5591',
  PLATFORM_WEB_ORIGIN: ADMIN,
  PLATFORM_MFA_KEY: randomBytes(32).toString('base64'),
  LOG_LEVEL: 'error',
});
// SHOT_MANAGEMENT=on walks the V2.5b customer-management screens; otherwise management stays off, as released in V2.5a.
const MANAGEMENT = process.env.SHOT_MANAGEMENT === 'on';
if (MANAGEMENT) process.env.PLATFORM_MANAGEMENT_ENABLED = 'true';
else delete process.env.PLATFORM_MANAGEMENT_ENABLED;

// ------------------------------------------------------------------ synthetic data only
const db = new pg.Client({ connectionString: migratorUrl });
await db.connect();
type Bed = 'occupied' | 'vacant' | 'out-of-service';
async function tenant(
  name: string,
  state: 'ACTIVE' | 'ONBOARDING' | 'SUSPENDED',
  createdAt: string,
  properties: { name: string; code: string; beds: Bed[] }[],
  idle = 0,
) {
  const orgId = randomUUID();
  await db.query(
    `INSERT INTO organizations (id, name, pending_activation, suspended_at, suspension_kind, suspension_reason, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,now())`,
    [
      orgId,
      name,
      state === 'ONBOARDING',
      state === 'SUSPENDED' ? new Date() : null,
      state === 'SUSPENDED' ? 'COMMERCIAL' : null,
      state === 'SUSPENDED' ? 'Sample suspension' : null,
      createdAt,
    ],
  );
  let n = 0;
  const resident = async () => {
    const id = randomUUID();
    n += 1;
    await db.query(
      `INSERT INTO residents (id, organization_id, first_name, last_name, phone, updated_at) VALUES ($1,$2,$3,'Sample',$4,now())`,
      [id, orgId, `Resident${n}`, `+9199000${String(n).padStart(5, '0')}`],
    );
    return id;
  };
  for (const property of properties) {
    const [propertyId, floorId] = [randomUUID(), randomUUID()];
    await db.query(
      `INSERT INTO properties (id, organization_id, code, name, updated_at) VALUES ($1,$2,$3,$4,now())`,
      [propertyId, orgId, property.code, property.name],
    );
    await db.query(
      `INSERT INTO floors (id, organization_id, property_id, label, ordinal, updated_at) VALUES ($1,$2,$3,'Floor 1',1,now())`,
      [floorId, orgId, propertyId],
    );
    let roomId = '';
    for (const [index, kind] of property.beds.entries()) {
      if (index % 4 === 0) {
        roomId = randomUUID();
        await db.query(
          `INSERT INTO rooms (id, organization_id, property_id, floor_id, label, updated_at) VALUES ($1,$2,$3,$4,$5,now())`,
          [roomId, orgId, propertyId, floorId, `R${index / 4 + 1}`],
        );
      }
      const bedId = randomUUID();
      await db.query(
        `INSERT INTO beds (id, organization_id, property_id, room_id, label, operational_status, out_of_service_reason, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6::"BedOperationalStatus",$7,now())`,
        [
          bedId,
          orgId,
          propertyId,
          roomId,
          `B${index}`,
          kind === 'out-of-service' ? 'OUT_OF_SERVICE' : 'IN_SERVICE',
          kind === 'out-of-service' ? 'repair' : null,
        ],
      );
      if (kind !== 'occupied') continue;
      const [residentId, booking, admission, checkIn] = [
        await resident(),
        randomUUID(),
        randomUUID(),
        randomUUID(),
      ];
      await db.query(
        `INSERT INTO bookings (id, organization_id, resident_id, bed_id, start_date, end_date, monthly_price, status, created_at, updated_at)
         VALUES ($1,$2,$3,$4,'2026-01-01','2027-01-01',1,'CONFIRMED',now(),now())`,
        [booking, orgId, residentId, bedId],
      );
      await db.query(
        `INSERT INTO admissions (id, organization_id, booking_id, resident_id, bed_id, admission_date, status, created_at, updated_at)
         VALUES ($1,$2,$3,$4,$5,'2026-01-01','ADMITTED',now(),now())`,
        [admission, orgId, booking, residentId, bedId],
      );
      await db.query(
        `INSERT INTO check_ins (id, organization_id, admission_id, resident_id, bed_id, booking_id, check_in_at, status, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,now(),'ACTIVE',now())`,
        [checkIn, orgId, admission, residentId, bedId, booking],
      );
    }
  }
  for (let i = 0; i < idle; i++) await resident();
}
const beds = (occupied: number, vacant: number, outOfService = 0): Bed[] => [
  ...Array<Bed>(occupied).fill('occupied'),
  ...Array<Bed>(outOfService).fill('out-of-service'),
  ...Array<Bed>(vacant).fill('vacant'),
];
await tenant('Sample Hostel One', 'ACTIVE', '2026-10-02T09:00:00Z', [
  { name: 'Main Building', code: 'MB', beds: beds(15, 7, 2) },
  { name: 'Annex', code: 'AX', beds: beds(6, 6) },
]);
await tenant('Sample Hostel Two', 'ACTIVE', '2026-11-11T09:00:00Z', [
  { name: 'Lakeview', code: 'LV', beds: beds(9, 7) },
]);
await tenant('Sample Hostel Three', 'ONBOARDING', '2026-12-05T09:00:00Z', [
  { name: 'Hill Road', code: 'HR', beds: [] },
]);
await tenant(
  'Sample Hostel Four',
  'SUSPENDED',
  '2026-09-20T09:00:00Z',
  [{ name: 'Station Road', code: 'SR', beds: beds(3, 5) }],
  1,
);

const password = `Pw-${randomUUID()}`;
const adminId = randomUUID();
const secret = randomBytes(20);
const adminEmail = 'screenshots@platform.test.invalid';
await db.query(
  'INSERT INTO platform_admins(id,email,display_name,password_hash,password_change_required,totp_secret_enc,totp_enrolled_at) VALUES($1,$2,$3,$4,false,$5,now())',
  [
    adminId,
    adminEmail,
    'Sample Administrator',
    await new PasswordHasher().hash(password),
    encryptSecret(secret, Buffer.from(process.env.PLATFORM_MFA_KEY!, 'base64'), adminId),
  ],
);

// ------------------------------------------------------------------ real API + production bundle behind the admin CSP
const app = await NestFactory.create(AppModule, { logger: ['error'], abortOnError: false });
configureApp(app, loadRuntimeConfig());
await app.listen(5590, '127.0.0.1');
const vercel = JSON.parse(readFileSync('apps/platform/vercel.json', 'utf8'));
const headers: Record<string, string> = Object.fromEntries(
  vercel.headers[0].headers.map((h: { key: string; value: string }) => [h.key, h.value]),
);
// Production reaches the API at another origin; here the proxy makes it the same origin. Everything else is unchanged.
headers['Content-Security-Policy'] = headers['Content-Security-Policy']!.replace(
  'connect-src https://api.trynook.in',
  "connect-src 'self'",
).replace('; upgrade-insecure-requests', '');
delete headers['Strict-Transport-Security'];
const dist = resolve('apps/platform/dist');
const server = createServer((req, res) => {
  if (req.url?.startsWith('/api/')) {
    const upstream = proxyRequest(
      { host: '127.0.0.1', port: 5590, path: req.url, method: req.method, headers: req.headers },
      (response) => {
        res.writeHead(response.statusCode!, response.headers);
        response.pipe(res);
      },
    );
    upstream.on('error', () => (res.writeHead(502), res.end()));
    req.pipe(upstream);
    return;
  }
  const path = resolve(dist, '.' + (req.url ?? '/').split('?')[0]!);
  const file =
    path.startsWith(dist) && existsSync(path) && extname(path) ? path : resolve(dist, 'index.html');
  const types: Record<string, string> = {
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.svg': 'image/svg+xml',
  };
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.setHeader('Content-Type', types[extname(file)] ?? 'application/octet-stream');
  res.end(readFileSync(file));
});
await new Promise<void>((r) => server.listen(5593, '127.0.0.1', r));

const browser = await puppeteer.launch({
  executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
  args: ['--no-first-run', '--disable-gpu'],
});
const problems: string[] = [];
try {
  const page = await browser.newPage();
  const customerManagement = async () => {
    const press = async (label: string) => {
      const handle = await page.evaluateHandle(
        (t: string) =>
          [...document.querySelectorAll('button, a')].find((b) => b.textContent?.trim() === t),
        label,
      );
      const element = handle.asElement() as any;
      assert.ok(element, `no button or link named ${label}`);
      await element.click();
    };
    const fill = async (label: string, value: string) => {
      for (const field of await page.$$('form label')) {
        const own = await field.evaluate((e: Element) => e.firstChild?.textContent ?? '');
        if (!own.trim().startsWith(label)) continue;
        const input = (await field.$('input')) as any;
        await input.click({ clickCount: 3 });
        await input.type(value);
        return;
      }
      throw new Error(`no field ${label}`);
    };
    const seen = async (value: string) =>
      page.waitForFunction(
        (v: string) => document.body.innerText.includes(v),
        { timeout: 15000 },
        value,
      );
    const here = async (hash: string, wait: string) => {
      await page.evaluate((h: string) => (window.location.hash = h), hash);
      await seen(wait);
    };
    const snap = async (name: string) =>
      page.screenshot({ path: `${out}/${name}.png`, fullPage: true });
    const pressNth = async (label: string, n: number) => {
      const handles = await page.evaluateHandle(
        (t: string) =>
          [...document.querySelectorAll('button')].filter((b) => b.textContent?.trim() === t),
        label,
      );
      const element = (await handles.getProperty(String(n))).asElement() as any;
      assert.ok(element, `no ${label} button number ${n}`);
      await element.click();
    };
    const choose = async (label: string, value: string) => {
      for (const field of await page.$$('form label')) {
        const own = await field.evaluate((e: Element) => e.firstChild?.textContent ?? '');
        if (!own.trim().startsWith(label)) continue;
        const select = (await field.$('select')) as any;
        await select.select(value);
        return;
      }
      throw new Error(`no select ${label}`);
    };

    await here('#/hostels', 'Sample Hostel Four');
    const nav = (await page.evaluate(
      () => document.querySelector('.sidebar')!.textContent,
    )) as string;
    for (const present of ['Hostels', 'Accounts']) assert.ok(nav.includes(present), present);
    for (const absent of ['Subscriptions', 'Billing'])
      assert.ok(!nav.includes(absent), `${absent} is V2.6 and must not be offered`);
    for (const present of ['Module access', 'Feature flags', 'Capacity limits', 'Backups'])
      assert.ok(nav.includes(present), present);
    await snap('13-hostels');

    // Wizard, step 1.
    await press('New customer');
    await seen('Step 1 of 4');
    await snap('14-wizard-1-details');
    await fill('Hostel name', 'Synthetic Customer Five');
    await fill('City', 'Pune');
    await press('Create hostel and continue');
    await seen('step 2 of 4');
    await snap('15-wizard-2-people-empty');

    // Step 2: owner, then manager. The temporary password is on screen once and is a throwaway for this scratch database.
    await press('Add owner');
    await fill('Name', 'Sample Owner');
    await fill('E-mail', 'owner@customer-five.test.invalid');
    await press('Create account');
    await seen('Shown once and never stored');
    await snap('16-wizard-2-temporary-password');
    await press('I have passed it on');
    await press('Add manager');
    await seen('Access to a single property is not available yet');
    await snap('17-wizard-2-manager-scope');
    await fill('Name', 'Sample Manager');
    await fill('E-mail', 'manager@customer-five.test.invalid');
    await press('Create account');
    await seen('Shown once and never stored');
    await press('I have passed it on');
    await seen('Invitation expires');
    await snap('18-wizard-2-people');

    // Step 3: property.
    await press('Continue');
    await seen('Add the first property');
    await fill('Property code', 'MAIN');
    await fill('Property name', 'Main building');
    await press('Add property');
    await seen('Main building');
    await snap('19-wizard-3-property');

    // Reload mid-wizard: the server remembers, nothing else does.
    await page.reload();
    await seen('Readiness'); // owner and property exist, so it resumes at the review step
    assert.equal(
      await page.evaluate(() => window.localStorage.length + window.sessionStorage.length),
      0,
    );
    await snap('20-wizard-4-review');
    await fill('Type', 'Synthetic Customer Five');
    await press('Activate hostel');
    await seen('Active');
    await seen('Property added');
    await snap('21-hostel-detail-history');

    // A half-finished customer resumes at the first open step.
    const three = (
      await db.query("SELECT id FROM organizations WHERE name = 'Sample Hostel Three'")
    ).rows[0].id;
    await here(`#/hostels/${three}/setup`, 'step 2 of 4');
    await snap('22-wizard-resume');

    // Suspended is unmistakable, and only that hostel.
    const four = (await db.query("SELECT id FROM organizations WHERE name = 'Sample Hostel Four'"))
      .rows[0].id;
    await here(`#/hostels/${four}`, 'Owners and managers cannot sign in');
    await snap('23-hostel-suspended');
    await here('#/accounts', 'Synthetic Customer Five');
    await snap('24-accounts');

    // ---- V2.5c controls, on synthetic hostels only. Each change asks for a reason and lands in the audit log.
    await here('#/modules', 'Module access');
    await seen('Digital agreements');
    await seen('Coming soon');
    await seen('Always on');
    await snap('27-modules');
    await press('Switch off');
    await fill('Reason', 'Rehearsal: switch the agreements module off');
    await snap('28-modules-reason');
    await press('Apply');
    await seen('is now off for');
    const off = (
      await db.query(
        "SELECT name FROM organizations WHERE 'DIGITAL_AGREEMENTS' = ANY(disabled_modules)",
      )
    ).rows;
    assert.equal(off.length, 1, 'exactly one hostel lost the module');
    const moduleAudit = (
      await db.query(
        "SELECT metadata FROM audit_events WHERE action = 'platform.control.module' ORDER BY occurred_at DESC LIMIT 1",
      )
    ).rows[0].metadata;
    assert.deepEqual(
      [moduleAudit.previous, moduleAudit.next, moduleAudit.reason],
      ['ENABLED', 'DISABLED', 'Rehearsal: switch the agreements module off'],
    );
    await snap('29-modules-off');
    await press('Switch on');
    await fill('Reason', 'Rehearsal: switch it back on');
    await press('Apply');
    await seen('is now on for');
    assert.equal(
      (await db.query('SELECT 1 FROM organizations WHERE cardinality(disabled_modules) > 0'))
        .rowCount,
      0,
    );

    await here('#/features', 'Availability');
    await seen('Insights preview');
    await snap('30-features');
    await pressNth('Change', 0);
    await choose('State', 'PILOT');
    await fill('Reason', 'Rehearsal: start a pilot');
    await press('Apply');
    await seen('is now Pilot');
    assert.equal(
      (await db.query("SELECT 1 FROM platform_feature_flags WHERE state = 'PILOT'")).rowCount,
      1,
    );
    await pressNth('Change', 2);
    await choose('For this hostel', 'on');
    await fill('Reason', 'Rehearsal: give this hostel access');
    await press('Apply');
    await seen('Saved for');
    assert.equal(
      (await db.query("SELECT 1 FROM organizations WHERE feature_overrides <> '{}'::jsonb"))
        .rowCount,
      1,
    );
    await seen('given access');
    await snap('31-features-override');

    await here('#/limits', 'Capacity limits');
    await seen('unlimited');
    await snap('32-limits');
    await press('Edit');
    await fill('Contracted beds', '200');
    await fill('Properties', '3');
    await fill('Reason', 'Rehearsal: contract limits');
    await snap('33-limits-edit');
    await press('Apply');
    await seen('of 200');
    const limited = (
      await db.query(
        'SELECT bed_capacity, property_limit, staff_limit FROM organizations WHERE property_limit = 3',
      )
    ).rows;
    assert.deepEqual(limited, [{ bed_capacity: 200, property_limit: 3, staff_limit: null }]);
    const limitAudit = (
      await db.query(
        "SELECT metadata FROM audit_events WHERE action = 'platform.control.limits' ORDER BY occurred_at DESC LIMIT 1",
      )
    ).rows[0].metadata;
    assert.deepEqual(limitAudit.next, { beds: 200, properties: 3, staff: null });
    await snap('34-limits-saved');

    await here('#/health', 'PostgreSQL');
    await seen('Operational');
    await seen('Not configured');
    await press('Check again');
    await seen('Response time');
    await snap('35-health');
    // ---- V2.5d: backup reporting. Synthetic runs go straight into the scratch database; nothing here is real.
    await here('#/backups', '02:00 IST');
    await seen('No reports yet');
    await seen('Not reported');
    await seen('Restore drills');
    await seen('Manually recorded');
    await seen('No executions match.');
    assert.ok(
      !(await page.evaluate(() => document.querySelector('.main-content')!.textContent)).includes(
        'Restore now',
      ),
    );
    await snap('36-backups-empty');
    const slotOf = (hour: number, minute: number, back = 0) => {
      const now = new Date();
      const slot = new Date(
        Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hour, minute),
      );
      if (slot > now) slot.setUTCDate(slot.getUTCDate() - 1);
      slot.setUTCDate(slot.getUTCDate() - back);
      return slot;
    };
    const insertRun = (
      type: string,
      id: string,
      status: string,
      startedAt: Date,
      extra: Record<string, unknown> = {},
    ) =>
      db.query(
        `INSERT INTO backup_runs (run_id, backup_type, status, trigger, started_at, completed_at, duration_ms, size_bytes, object_count, artifact_reference, integrity_status, encryption_status, failure_category)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [
          id,
          type,
          status,
          extra.trigger ?? null,
          startedAt,
          status === 'RUNNING' ? null : new Date(startedAt.getTime() + 4000),
          status === 'RUNNING' ? null : 4000,
          extra.size ?? null,
          extra.objects ?? null,
          extra.ref ?? null,
          extra.integrity ?? 'NOT_CHECKED',
          extra.encryption ?? 'NOT_CHECKED',
          extra.failure ?? null,
        ],
      );
    for (const back of [0, 1, 2])
      await insertRun('DATABASE', `synthetic-db-0${back}`, 'SUCCESS', slotOf(20, 30, back), {
        trigger: 'SCHEDULED',
        size: 445281 + back,
        ref: `nook-synthetic-${back}`,
        integrity: 'VERIFIED',
        encryption: 'ENCRYPTED',
      });
    await insertRun('OBJECT_STORAGE', 'synthetic-ph-old', 'SUCCESS', slotOf(21, 0, 2), {
      trigger: 'SCHEDULED',
      size: 216,
      objects: 0,
      ref: 'photos-synthetic-old',
      encryption: 'ENCRYPTED',
    });
    await insertRun('OBJECT_STORAGE', 'synthetic-ph-fail', 'FAILED', slotOf(21, 0, 0), {
      trigger: 'SCHEDULED',
      failure: 'STORAGE_UNAVAILABLE',
    });
    await page.reload();
    await seen('Successful and current');
    await seen('Latest backup failed');
    await seen('storage unavailable');
    const text = (await page.evaluate(
      () => document.querySelector('.main-content')!.textContent,
    )) as string;
    assert.ok(
      text.includes('Last successful backup'),
      'the last success is shown next to the failed latest run',
    );
    assert.ok(text.includes('Integrity verified') && text.includes('Encrypted'));
    assert.ok(/latest run failed/.test(text), 'a warning is shown');
    await snap('36-backups');
    // Filters and paging act on the server's history.
    await page.evaluate(() => {
      const select = [...document.querySelectorAll('.pc-filters label')]
        .find((l) => l.firstChild?.textContent?.trim() === 'Outcome')!
        .querySelector('select') as HTMLSelectElement;
      select.value = 'FAILED';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.waitForFunction(() => document.body.innerText.includes('1 execution ·'), {
      timeout: 15000,
    });
    await snap('36-backups-filtered');
    await page.evaluate(() => {
      const select = [...document.querySelectorAll('.pc-filters label')]
        .find((l) => l.firstChild?.textContent?.trim() === 'Outcome')!
        .querySelector('select') as HTMLSelectElement;
      select.value = '';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.waitForFunction(() => document.body.innerText.includes('5 executions ·'), {
      timeout: 15000,
    });
    await press('Refresh');
    await here('#/overview', 'Occupancy');
    await seen('Beds');
    await seen('All backups');
    await seen('Latest backup failed');
    await snap('37-overview');

    // Mobile.
    await page.setViewport({ width: 390, height: 844 });
    for (const [hash, wait, name] of [
      ['#/overview', 'Occupancy', '38-mobile-overview'],
      ['#/modules', 'Module access', '39-mobile-modules'],
      ['#/limits', 'Capacity limits', '40-mobile-limits'],
      ['#/health', 'PostgreSQL', '41-mobile-health'],
      ['#/backups', '02:00 IST', '42-mobile-backups'],
    ] as const) {
      await here(hash, wait);
      await snap(name);
    }
    await here(`#/hostels/${three}/setup`, 'step 2 of 4');
    await snap('25-mobile-wizard');
    await here(`#/hostels/${four}`, 'Owners and managers cannot sign in');
    await snap('26-mobile-hostel');
  };
  page.on('pageerror', (e) => problems.push(`pageerror ${e}`));
  // Chrome logs every non-2xx response (the signed-out 401, the deliberate 404 probes). Anything else, CSP included, is a problem.
  page.on(
    'console',
    (m) =>
      m.type() === 'error' &&
      !m.text().startsWith('Failed to load resource') &&
      problems.push(`console ${m.text()}`),
  );
  await page.evaluateOnNewDocument(() =>
    document.addEventListener('securitypolicyviolation', (e) =>
      console.error(`CSP ${e.violatedDirective} ${e.blockedURI}`),
    ),
  );
  await page.setViewport({ width: 1440, height: 1000 });
  const text = (value: string) =>
    page.waitForFunction(
      (v: string) => document.body.innerText.includes(v),
      { timeout: 15000 },
      value,
    );
  const shot = async (name: string) =>
    page.screenshot({ path: `${out}/${name}.png`, fullPage: true });
  const go = async (hash: string, wait: string) => {
    await page.evaluate((h: string) => (window.location.hash = h), hash);
    await text(wait);
  };

  await page.goto(ADMIN);
  await text('For Nook administrators only');
  await shot('01-sign-in');
  await page.type('input[type=email]', adminEmail);
  await page.type('input[type=password]', password);
  await page.click('button[type=submit]');
  await text('6-digit code');
  await shot('02-second-factor');
  await page.type(
    'input[autocomplete=one-time-code]',
    totpCode(secret, Math.floor(Date.now() / 30000)),
  );
  await page.click('button[type=submit]');
  await text('Revenue and subscriptions');
  await new Promise((r) => setTimeout(r, 300));
  await shot('03-overview');
  if (MANAGEMENT) {
    await customerManagement();
    assert.deepEqual(problems, [], `browser problems: ${problems.join(' | ')}`);
    console.log('SCREENSHOTS_OK management', out);
    await browser.close();
    server.close();
    await app.close();
    await db.end();
    process.exit(0);
  }

  await go('#/organizations', 'Sample Hostel One');
  await shot('04-organizations');
  await page.type('input[type=search]', 'two');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => !document.body.innerText.includes('Sample Hostel One'), {
    timeout: 10000,
  });
  await shot('05-organizations-search');
  const link = await page.evaluateHandle(() =>
    [...document.querySelectorAll('a')].find((a) => a.textContent === 'Sample Hostel Two'),
  );
  await (link.asElement() as any).click();
  await text('Lakeview');
  await shot('06-organization-detail');
  await go('#/properties', 'Annex');
  await shot('07-properties');
  await go('#/health', 'PostgreSQL');
  await shot('08-system-health');
  await go('#/audit', 'Audit Logs');
  await shot('09-audit-logs');
  await go('#/settings', 'Recovery codes');
  await shot('10-settings');

  // What the API actually returned, and what is NOT reachable.
  // A string, not a function: the transpiler adds helpers to named functions that the browser does not have.
  const probe = (await page.evaluate(`(async () => {
    const get = async (path) => {
      const response = await fetch('/api/v1/platform' + path, { credentials: 'include' });
      return { status: response.status, text: await response.text() };
    };
    return {
      overview: await get('/overview'),
      hostels: (await get('/hostels')).status,
      accounts: (await get('/accounts')).status,
    };
  })()`)) as { overview: { status: number; text: string }; hostels: number; accounts: number };
  assert.equal(probe.hostels, 404);
  assert.equal(probe.accounts, 404);
  assert.ok(
    !/Resident\d|\+9199|phone|email/i.test(probe.overview.text),
    'overview leaked resident data',
  );
  const nav = await page.evaluate(() => document.querySelector('.sidebar')!.textContent);
  for (const absent of [
    'Hostels',
    'Accounts',
    'Subscriptions',
    'Module access',
    'Feature flags',
    'Capacity limits',
  ])
    assert.ok(!nav!.includes(absent), `${absent} must not be offered`);
  assert.ok(nav!.includes('Backups'), 'the read-only Backups page is always offered');

  await page.setViewport({ width: 390, height: 844 });
  await go('#/overview', 'Revenue and subscriptions');
  await shot('11-mobile-overview');
  await page.click('.mobile-menu');
  await shot('12-mobile-menu');
  assert.deepEqual(problems, [], `browser problems: ${problems.join(' | ')}`);
  console.log('SCREENSHOTS_OK', out, JSON.parse(probe.overview.text).data.organizations);
} finally {
  await browser.close();
  server.close();
  await app.close();
  await db.end();
}
