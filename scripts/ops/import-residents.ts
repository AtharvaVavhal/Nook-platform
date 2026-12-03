// Import existing residents from a CSV file. Dry run by default.
//   NOOK_IMPORT_EMAIL=... NOOK_IMPORT_PASSWORD=... node --import tsx scripts/ops/import-residents.ts \
//     --file residents.csv --api https://api.example/api/v1 --origin https://app.example --out /private/dir
//   Add --commit --confirm-plan <id from the preview> to write. See docs/ops/RESIDENT_IMPORT.md.
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import {
  balancesOutsideNook,
  bedKey,
  checkAgainstHostel,
  commitRows,
  nameKey,
  normalizeIndianMobile,
  planId,
  summarize,
  toCsv,
  validateFile,
  type Existing,
  type Journal,
  type Problem,
  type Step,
} from '../../apps/api/src/onboarding/import-residents.js';

const stop = (message: string): never => {
  console.error(`STOP: ${message}`);
  process.exit(2);
};
const { values: args } = parseArgs({
  options: {
    file: { type: 'string' },
    api: { type: 'string' },
    origin: { type: 'string' },
    out: { type: 'string' },
    commit: { type: 'boolean', default: false },
    'confirm-plan': { type: 'string' },
    'accept-balances-outside-nook': { type: 'boolean', default: false },
  },
});
const { file, api, origin, out } = args;
if (!file || !api || !origin || !out) stop('--file, --api, --origin and --out are required');
const url = new URL(api!);
if (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname))
  stop('--api must use https (plain http is allowed only for this machine)');
const email = process.env.NOOK_IMPORT_EMAIL;
const password = process.env.NOOK_IMPORT_PASSWORD;
if (!email || !password) stop('set NOOK_IMPORT_EMAIL and NOOK_IMPORT_PASSWORD');

const outDir = resolve(out!);
mkdirSync(outDir, { recursive: true, mode: 0o700 });
const write = (name: string, text: string, flag = 'w') => {
  const fd = openSync(join(outDir, name), flag, 0o600);
  try {
    writeSync(fd, text);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
};
const report = (name: string, problems: Problem[]) =>
  write(
    name,
    toCsv([
      ['line', 'field', 'message'],
      ...problems.map((p) => [String(p.line), p.field, p.message]),
    ]),
  );

const text = readFileSync(file!, 'utf8');
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
const { rows, problems } = validateFile(text, today);
if (problems.length) {
  report('errors.csv', problems);
  for (const p of problems.slice(0, 20)) console.log(`line ${p.line} ${p.field}: ${p.message}`);
  stop(`${problems.length} file error(s); see ${join(outDir, 'errors.csv')}. Nothing was sent.`);
}

let cookies = '';
let csrf = '';
const request = async (method: string, path: string, body?: unknown) => {
  const response = await fetch(`${api}${path}`, {
    method,
    redirect: 'error',
    headers: {
      Origin: origin!,
      'content-type': 'application/json',
      ...(cookies ? { Cookie: cookies, 'x-csrf-token': csrf } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || json === null)
    throw new Error(
      `${method} ${path.split('?')[0]} answered ${response.status}: ${String(json?.message ?? json?.code ?? 'not an API response').slice(0, 200)}`,
    );
  return { response, data: json.data ?? json };
};
const call = async (method: string, path: string, body?: unknown) =>
  (await request(method, path, body)).data;
type Item = Record<string, string | null> & { id: string };
type Page = { items?: Item[]; totalPages?: number } | Item[];
const items = (data: unknown): Item[] =>
  Array.isArray(data) ? (data as Item[]) : ((data as { items?: Item[] }).items ?? []);
const all = async (path: string) => {
  const found: Item[] = [];
  for (let page = 1; ; page += 1) {
    const data = (await call('GET', `${path}?page=${page}&limit=100`)) as Page;
    found.push(...items(data));
    if (Array.isArray(data) || page >= (data.totalPages ?? 1)) return found;
  }
};

// One import at a time per server on this machine: two runs would both pass the checks and create the same residents.
// It cannot see an import running on another machine.
const lock = join(tmpdir(), `nook-import-${url.host.replace(/[^a-z0-9.-]/gi, '_')}.lock`);
try {
  writeFileSync(lock, String(process.pid), { flag: 'wx' });
} catch {
  stop(
    `another import may be running. If you are sure none is (for example after a crash), delete ${lock}`,
  );
}
process.on('exit', () => rmSync(lock, { force: true }));
process.on('SIGINT', () => process.exit(130));
process.on('SIGTERM', () => process.exit(143));

const login = await request('POST', '/auth/login', { email, password });
const set = login.response.headers.getSetCookie().map((c) => c.split(';')[0]!);
cookies = set.join('; ');
csrf = set.find((c) => c.startsWith('nook_csrf='))?.slice('nook_csrf='.length) ?? '';
try {
  const { user } = (await call('GET', '/auth/me')) as {
    user: {
      role: string;
      passwordChangeRequired: boolean;
      organization: { id: string; name: string };
    };
  };
  if (user.role !== 'OWNER') stop('sign in as the OWNER of the target hostel');
  if (user.passwordChangeRequired) stop('change the temporary password in the staff portal first');
  const organizationId = user.organization.id;
  const organizationName = user.organization.name;

  const existing: Existing = {
    beds: new Map(),
    free: new Map(),
    phones: new Set(),
    names: new Set(),
  };
  for (const property of items(await call('GET', '/properties'))) {
    for (const room of await all(`/properties/${property.id}/rooms`))
      for (const bed of items(await call('GET', `/rooms/${room.id}/beds`)))
        if (bed.operationalStatus === 'IN_SERVICE' && !bed.archivedAt)
          existing.beds.set(bedKey(property.code!, room.label!, bed.label!), bed.id);
  }
  for (const period of new Set(rows.map((r) => `${r.checkInDate}|${r.endDate}`))) {
    const [start, end] = period.split('|');
    const free = await call('GET', `/bookings/beds/available?startDate=${start}&endDate=${end}`);
    existing.free.set(period, new Set(items(free).map((b) => b.id ?? b.bedId!)));
  }
  for (const resident of await all('/residents')) {
    const phone = resident.phone && normalizeIndianMobile(resident.phone);
    if (phone) existing.phones.add(phone);
    existing.names.add(nameKey(resident.firstName!, resident.lastName!));
  }

  const plan = planId(text, api!, organizationId);
  const journalName = `journal-${plan}.jsonl`;
  const journal: Journal = new Map();
  try {
    for (const line of readFileSync(join(outDir, journalName), 'utf8').split('\n')) {
      if (!line) continue;
      const entry = JSON.parse(line) as { line: number; step: Step; id: string };
      journal.set(entry.line, { ...journal.get(entry.line), [entry.step]: entry.id });
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }

  const checked = checkAgainstHostel(rows, existing, journal);
  report('errors.csv', checked.problems);
  report('warnings.csv', checked.warnings);
  write(
    'preview.csv',
    toCsv([
      'line,name,phone,property,room,bed,monthly_rent,check_in,booking_end,opening_balance,status'.split(
        ',',
      ),
      ...rows.map((r) => [
        String(r.line),
        `${r.firstName} ${r.lastName}`,
        r.phone,
        r.propertyCode,
        r.room,
        r.bed,
        r.monthlyRent,
        r.checkInDate,
        r.endDate,
        r.openingBalance,
        journal.get(r.line)?.checkin ? 'already imported' : 'to import',
      ]),
    ]),
  );
  write('balances-outside-nook.csv', toCsv(balancesOutsideNook(rows)));
  const totals = summarize(rows);
  console.log(`Hostel: ${organizationName}`);
  console.log(JSON.stringify(totals));
  console.log(
    `errors: ${checked.problems.length}; warnings: ${checked.warnings.length}; plan: ${plan}`,
  );
  if (totals.withOpeningBalance || Number(totals.depositHeldTotal))
    console.log(
      'Opening balances and deposits are NOT written to Nook. Keep them in the hostel record.',
    );
  if (checked.problems.length) {
    for (const p of checked.problems.slice(0, 20))
      console.log(`line ${p.line} ${p.field}: ${p.message}`);
    process.exitCode = 2;
  } else if (!args.commit) {
    console.log(`DRY RUN: nothing was written. Review ${join(outDir, 'preview.csv')}.`);
  } else if (args['confirm-plan'] !== plan) {
    stop(`--commit needs --confirm-plan ${plan} (the plan you reviewed)`);
  } else if (
    (totals.withOpeningBalance || Number(totals.depositHeldTotal)) &&
    !args['accept-balances-outside-nook']
  ) {
    stop('add --accept-balances-outside-nook to confirm balances and deposits stay outside Nook');
  } else {
    const result = await commitRows(rows, existing.beds, call, journal, (line, step, id) =>
      write(journalName, `${JSON.stringify({ line, step, id })}\n`, 'a'),
    );
    const summary = { plan, at: new Date().toISOString(), by: email, ...totals, ...result };
    write(`summary-${plan}.json`, `${JSON.stringify(summary, null, 2)}\n`);
    console.log(
      `imported: ${result.imported}; already done: ${result.skipped}; failed: ${result.failed ? `line ${result.failed.line}: ${result.failed.message}` : 'none'}`,
    );
    if (result.failed) process.exitCode = 1;
  }
} finally {
  await call('POST', '/auth/logout').catch(() => undefined);
}
