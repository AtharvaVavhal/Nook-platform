import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';

// UNIT TESTS ONLY: psql, pg_dump, age and curl are stand-ins that never reach a database or a network. The lock,
// the files, the signals and the processes are real and confined to freshly created temporary directories.
const ROOT = new URL('../../../', import.meta.url).pathname.replace(/\/$/, '');
const BACKUP = join(ROOT, 'docs/production/deploy-kit/backup/backup.sh');
const FRESHNESS = join(ROOT, 'scripts/ops/check-backup-freshness.sh');
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'backup-reliability-unit-')));
after(() => {
  rmSync(WORK, { recursive: true, force: true });
  provider?.closeAllConnections();
  provider?.close();
});

const HEARTBEAT = 'http://127.0.0.1:1/ping/SYNTHETIC_HEARTBEAT_SECRET';
const FAILURE = 'http://127.0.0.1:1/ping/SYNTHETIC_FAILURE_SECRET';
const read = (p: string) => (existsSync(p) ? readFileSync(p, 'utf8') : '');
const q = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Faults {
  psqlFail?: string;
  dumpFail?: boolean;
  ageFail?: boolean;
  ageSeconds?: number;
  curlFail?: 'heartbeat' | 'all';
}

function setup(f: Faults = {}) {
  const dir = mkdtempSync(join(WORK, 'case-'));
  const bin = join(dir, 'bin');
  const volume = join(dir, 'volume');
  mkdirSync(bin);
  mkdirSync(volume);
  const calls = join(dir, 'calls');
  const alerts = join(dir, 'alerts');
  const curlArgs = join(dir, 'curl-args');
  const shim = (name: string, body: string) =>
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o700 });
  shim(
    'psql',
    `${f.psqlFail ? `case "$*" in *${q(f.psqlFail)}*) echo SYNTHETIC_DATABASE_DETAIL >&2; exit 2;; esac` : ''}
case "$*" in
 *'-f '*) ;;
 *'SHOW server_version_num'*) echo 170011;;
 *to_regclass*) echo t;;
 *'SELECT migration_name'*) echo 20261201_unit;;
 *'count(*) FILTER'*) echo '1|0';;
 *'SELECT EXISTS'*) echo f;;
 *) exit 97;;
esac`,
  );
  shim(
    'pg_dump',
    `[ "$1" != --version ] || { echo 'pg_dump (PostgreSQL) 17.11'; exit 0; }
${f.dumpFail ? 'echo SYNTHETIC_DATABASE_DETAIL >&2; exit 5' : 'printf SYNTHETIC_DUMP'}`,
  );
  shim(
    'age',
    `echo age >> ${q(calls)}
${f.ageSeconds ? `sleep ${f.ageSeconds}` : ''}
${f.ageFail ? 'exit 6' : 'cat'}`,
  );
  // Records the arguments, and separately the address (from standard input) with the message.
  shim(
    'curl',
    `printf '%s\\n' "$*" >> ${q(curlArgs)}
url="$(cat)"; msg=''
while [ $# -gt 0 ]; do [ "$1" != --data-raw ] || msg="$2"; shift; done
printf '%s | %s\\n' "$url" "$msg" >> ${q(alerts)}
printf 'OK\\n200'
${f.curlFail === 'all' ? 'exit 22' : f.curlFail === 'heartbeat' ? 'case "$url" in *HEARTBEAT*) exit 22;; esac' : ''}`,
  );
  const env: Record<string, string> = {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: dir,
    BACKUP_TMPDIR: dir,
    BACKUP_DIR: volume,
    BACKUP_ALLOW_UNMOUNTED: '1',
    BACKUP_DB_HOST: '127.0.0.1',
    BACKUP_DB_NAME: 'synthetic',
    BACKUP_DB_USER: 'nook_backup',
    BACKUP_DB_PASSWORD: 'SYNTHETIC_PASSWORD',
    DB_CA_PEM: 'SYNTHETIC_PUBLIC_CA',
    AGE_RECIPIENTS: 'age1synthetic',
    BACKUP_EXPECTED_MIGRATIONS_SHA256: createHash('sha256').update('20261201_unit\n').digest('hex'),
    HEARTBEAT_URL: HEARTBEAT,
    BACKUP_FAILURE_URL: FAILURE,
    BACKUP_NOTIFY_SUCCESS_STATUS: '200',
    BACKUP_NOTIFY_SUCCESS_BODY: 'OK',
    BACKUP_NOTIFY_RETRY_SECONDS: '0',
  };
  return { dir, bin, volume, calls, alerts, curlArgs, env };
}
type Case = ReturnType<typeof setup>;

function run(s: Case, extra: Record<string, string> = {}) {
  const r = spawnSync('bash', [BACKUP], {
    env: { ...s.env, ...extra },
    encoding: 'utf8',
    timeout: 20000,
  });
  const output = `${r.stdout}${r.stderr}`;
  for (const secret of ['SYNTHETIC_PASSWORD', 'SECRET', 'SYNTHETIC_DATABASE_DETAIL'])
    assert.ok(!output.includes(secret), `sensitive output: ${secret}`);
  return { code: r.status, output };
}
const published = (s: Case) =>
  existsSync(join(s.volume, 'daily'))
    ? readdirSync(join(s.volume, 'daily')).filter((n) => n.startsWith('nook-'))
    : [];
const alerts = (s: Case) => read(s.alerts).split('\n').filter(Boolean);
const lockState = (s: Case) => read(join(s.volume, '.nook-backup.flock'));

async function startSlow(s: Case) {
  // Its own process group, so a test can stop the whole job the way a container stop would.
  const child = spawn('bash', [BACKUP], { env: s.env, stdio: 'ignore', detached: true });
  const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
    child.on('exit', (code, signal) => resolve({ code, signal })),
  );
  for (let n = 0; n < 2000 && !read(s.calls).includes('age'); n++) await wait(10);
  assert.ok(read(s.calls).includes('age'), 'the backup never reached encryption');
  return { child, done };
}

test('success sends only the heartbeat, with the address kept out of curl arguments', () => {
  const s = setup();
  assert.equal(run(s).code, 0);
  assert.equal(alerts(s).length, 1);
  assert.match(alerts(s)[0]!, /SYNTHETIC_HEARTBEAT_SECRET.*nook-backup succeeded/);
  assert.ok(!read(s.curlArgs).includes('SECRET'));
  assert.equal(lockState(s), '', 'a finished run leaves no running marker');
});

test('database, dump and encryption failures publish nothing and send one failure notice', () => {
  for (const [fault, reason] of [
    [{ psqlFail: 'SHOW server_version_num' }, 'unexpected server major version|preflight'],
    [{ psqlFail: 'count(*) FILTER' }, 'migration ledger'],
    [{ psqlFail: '-f ' }, 'privilege verification'],
    [{ dumpFail: true }, 'dump, encryption or digest failed'],
    [{ ageFail: true }, 'dump, encryption or digest failed'],
  ] as const) {
    const s = setup(fault);
    const r = run(s);
    assert.notEqual(r.code, 0, JSON.stringify(fault));
    assert.deepEqual(published(s), []);
    assert.equal(alerts(s).length, 1, JSON.stringify(alerts(s)));
    assert.match(alerts(s)[0]!, /SYNTHETIC_FAILURE_SECRET.*nook-backup failed/);
    assert.match(alerts(s)[0]!, new RegExp(`${reason}|unexpected error`));
    assert.equal(lockState(s), '');
  }
});

test('a configuration failure before the lock is still reported', () => {
  const s = setup();
  const r = run(s, { BACKUP_EXPECTED_MIGRATIONS_SHA256: 'not-a-hash' });
  assert.equal(r.code, 1);
  assert.match(alerts(s).join(), /nook-backup failed: invalid expected migration hash/);
  assert.ok(!existsSync(join(s.volume, '.nook-backup.flock')));
});

test('a failed heartbeat fails the run but keeps the published backup', () => {
  const s = setup({ curlFail: 'heartbeat' });
  const r = run(s);
  assert.equal(r.code, 1);
  assert.match(r.output, /heartbeat failed/);
  assert.equal(published(s).length, 1);
  assert.match(alerts(s).at(-1)!, /SYNTHETIC_FAILURE_SECRET.*heartbeat failed/);
});

test('when no notification can be sent the run still fails and says so', () => {
  const s = setup({ dumpFail: true, curlFail: 'all' });
  const r = run(s);
  assert.equal(r.code, 1);
  assert.match(r.output, /failure notification could not be sent/);
});

test('a plain-HTTP address that is not loopback is never contacted', () => {
  const s = setup({ dumpFail: true });
  const r = run(s, { BACKUP_FAILURE_URL: 'http://alerts.invalid/x' });
  assert.equal(r.code, 1);
  assert.deepEqual(alerts(s), []);
});

test('outside the rehearsal both alert addresses are mandatory', () => {
  for (const missing of ['HEARTBEAT_URL', 'BACKUP_FAILURE_URL']) {
    const s = setup();
    const r = run(s, {
      BACKUP_ALLOW_UNMOUNTED: '0',
      BACKUP_STORAGE_APPROVAL: 'synthetic',
      RAILWAY_VOLUME_MOUNT_PATH: s.volume,
      [missing]: '',
    });
    assert.equal(r.code, 1);
    assert.match(r.output, new RegExp(`missing variable ${missing}`));
  }
});

test('a second run cannot take an active writer’s lock', async () => {
  const s = setup({ ageSeconds: 2 });
  const { done } = await startSlow(s);
  const second = run(s);
  assert.equal(second.code, 1);
  assert.match(second.output, /another writer holds the backup lock/);
  assert.match(lockState(s), /^running /, 'the refused run must not touch the holder’s marker');
  assert.equal((await done).code, 0);
  assert.equal(published(s).length, 1);
});

test('a terminated run cleans up, reports, and does not block the next one', async () => {
  const s = setup({ ageSeconds: 2 });
  const { child, done } = await startSlow(s);
  process.kill(-child.pid!, 'SIGTERM');
  assert.notEqual((await done).code, 0);
  assert.deepEqual(published(s), []);
  assert.match(alerts(s).join(), /nook-backup failed/);
  assert.equal(lockState(s), '');
  writeFileSync(join(s.bin, 'age'), '#!/bin/sh\ncat\n', { mode: 0o700 });
  assert.equal(run(s).code, 0);
});

test('a killed run leaves no stale lock; the next one reports it and succeeds', async () => {
  const s = setup({ ageSeconds: 2 });
  const { child, done } = await startSlow(s);
  process.kill(-child.pid!, 'SIGKILL');
  assert.equal((await done).signal, 'SIGKILL');
  assert.deepEqual(alerts(s), [], 'a killed process cannot report itself');
  writeFileSync(join(s.bin, 'age'), '#!/bin/sh\ncat\n', { mode: 0o700 });
  const next = run(s);
  assert.equal(next.code, 0, next.output);
  assert.match(next.output, /previous backup run did not finish/);
  assert.match(next.output, /1 unfinished staging directories remain/);
  assert.match(alerts(s)[0]!, /SYNTHETIC_FAILURE_SECRET.*previous run did not finish/);
  assert.equal(published(s).length, 1);
});

/** Replaces the encryption stand-in with one that records its process id and then hangs. */
function hang(s: Case, ignoreTerm = false) {
  const pids = join(s.dir, 'pids');
  writeFileSync(
    join(s.bin, 'age'),
    `#!/bin/sh\n${ignoreTerm ? "trap '' TERM\n" : ''}echo age >> ${q(s.calls)}\necho $$ >> ${q(pids)}\nexec sleep 30\n`,
    { mode: 0o700 },
  );
  return pids;
}
const unhang = (s: Case) => writeFileSync(join(s.bin, 'age'), '#!/bin/sh\ncat\n', { mode: 0o700 });
function assertGone(pids: string) {
  for (const pid of read(pids).split('\n').filter(Boolean))
    assert.throws(() => process.kill(Number(pid), 0), `process ${pid} survived`);
}
const pendingDirs = (s: Case) =>
  existsSync(join(s.volume, 'daily'))
    ? readdirSync(join(s.volume, 'daily')).filter((n) => n.startsWith('.pending.'))
    : [];
const failureRecord = (s: Case) => read(join(s.volume, '.nook-backup.last-failure'));

for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) {
  test(`${signal} to the script process alone stops every child, reports and frees the lock`, async () => {
    const s = setup();
    const pids = hang(s);
    const { child, done } = await startSlow(s);
    const started = Date.now();
    child.kill(signal);
    assert.equal((await done).code, 1);
    assert.ok(Date.now() - started < 15000, 'waited for the hung child'); // it sleeps for 30 s
    assertGone(pids);
    assert.equal(alerts(s).length, 1);
    assert.match(alerts(s)[0]!, new RegExp(`terminated by ${signal} during dump`));
    assert.deepEqual(pendingDirs(s), []);
    assert.match(failureRecord(s), /stage=dump reason=terminated by/);
    unhang(s);
    assert.equal(run(s).code, 0);
  });
}

test('a child that ignores SIGTERM is killed after the grace period, keeping the evidence', async () => {
  const s = setup();
  s.env.BACKUP_STOP_GRACE_SECONDS = '1';
  const pids = hang(s, true);
  const { child, done } = await startSlow(s);
  child.kill('SIGTERM');
  assert.equal((await done).code, 1);
  assertGone(pids);
  assert.match(alerts(s).join(), /terminated by SIGTERM/);
  assert.equal(pendingDirs(s).length, 1);
  assert.match(lockState(s), /^running /);
  unhang(s);
  const next = run(s);
  assert.equal(next.code, 0, next.output);
  assert.match(next.output, /previous backup run did not finish/);
});

test('the notice leaves before a short platform grace period ends in SIGKILL', async () => {
  const s = setup();
  s.env.BACKUP_STOP_GRACE_SECONDS = '30';
  const pids = hang(s, true);
  const { child, done } = await startSlow(s);
  child.kill('SIGTERM');
  // Well inside the 30-second grace period, while the child is still ignoring SIGTERM.
  for (let n = 0; n < 500 && !alerts(s).length; n++) await wait(10);
  assert.match(alerts(s).join(), /terminated by SIGTERM/);
  child.kill('SIGKILL');
  assert.equal((await done).signal, 'SIGKILL');
  await wait(1500);
  assertGone(pids);
});

test('killing the supervisor takes the whole job with it and frees the lock', async () => {
  const s = setup();
  const pids = hang(s);
  const { child, done } = await startSlow(s);
  child.kill('SIGKILL');
  await done;
  await wait(1500);
  assertGone(pids);
  unhang(s);
  const next = run(s);
  assert.equal(next.code, 0, next.output);
  assert.match(next.output, /previous backup run did not finish/);
});

test('a job killed under the supervisor is reported and leaves no orphan', async () => {
  const s = setup();
  const pids = hang(s);
  const { done } = await startSlow(s);
  process.kill(Number(lockState(s).split(' ')[1]), 'SIGKILL'); // the job shell only, as the OOM killer might
  assert.equal((await done).signal, 'SIGKILL');
  assertGone(pids);
  assert.match(alerts(s).join(), /killed by signal 9 during dump/);
});

test('the lock is refused while any other holder has it', async () => {
  const s = setup();
  const holder = spawn(
    'python3',
    [
      '-c',
      'import fcntl,sys,time;f=open(sys.argv[1],"a");fcntl.flock(f,fcntl.LOCK_EX);print(1,flush=True);time.sleep(30)',
      join(s.volume, '.nook-backup.flock'),
    ],
    { stdio: ['ignore', 'pipe', 'ignore'] },
  );
  await new Promise((r) => holder.stdout.once('data', r));
  assert.match(run(s).output, /another writer holds the backup lock/);
  holder.kill('SIGKILL');
});

test('a hung dump times out, is reported, and the next run succeeds', () => {
  const s = setup();
  const pids = hang(s);
  const started = Date.now();
  const r = run(s, { BACKUP_MAX_SECONDS: '8' });
  assert.equal(r.code, 1);
  assert.ok(Date.now() - started < 18000, 'waited for the hung child');
  assert.match(r.output, /timed out after 8 seconds during dump/);
  assert.match(alerts(s).join(), /timed out after 8 seconds during dump/);
  assert.equal(alerts(s).length, 1);
  assert.match(failureRecord(s), /timed out/);
  assertGone(pids);
  assert.deepEqual(published(s), []);
  unhang(s);
  assert.equal(run(s).code, 0);
});

test('invalid time limits stop the run before it starts, with a notice', () => {
  for (const name of [
    'BACKUP_MAX_SECONDS',
    'BACKUP_STOP_GRACE_SECONDS',
    'BACKUP_LOCK_WAIT_SECONDS',
    'BACKUP_STATEMENT_SECONDS',
  ])
    for (const value of ['0', '-1', 'x', '1.5', '999999999']) {
      const s = setup();
      const r = run(s, { [name]: value });
      assert.equal(r.code, 1, `${name}=${value}`);
      assert.match(alerts(s).join(), new RegExp(`invalid ${name}`));
      assert.deepEqual(published(s), []);
    }
});

test('database timeouts are passed to every session and to the dump', () => {
  const s = setup();
  const seen = join(s.dir, 'seen');
  writeFileSync(
    join(s.bin, 'pg_dump'),
    `#!/bin/sh\n[ "$1" != --version ] || { echo 'pg_dump (PostgreSQL) 17.11'; exit 0; }\necho "$* | $PGOPTIONS" > ${q(seen)}\nprintf X\n`,
    { mode: 0o700 },
  );
  assert.equal(run(s, { BACKUP_LOCK_WAIT_SECONDS: '7', BACKUP_STATEMENT_SECONDS: '9' }).code, 0);
  assert.match(read(seen), /--lock-wait-timeout=7000 .*statement_timeout=9s -c lock_timeout=7s/);
});

/** An rm that fails for paths matching the shell pattern and otherwise behaves normally. */
const brokenRm = (s: Case, pattern: string) =>
  writeFileSync(
    join(s.bin, 'rm'),
    `#!/bin/sh\ncase "$*" in ${pattern}) echo 'rm: refused' >&2; exit 1;; esac\nexec /bin/rm "$@"\n`,
    { mode: 0o700 },
  );
for (const [label, pattern] of [
  ['temporary files', '*/nook-backup.*'],
  ['staging data', '*.pending.*'],
  ['both', '*/nook-backup.*|*.pending.*'],
] as const) {
  test(`a failed removal of ${label} neither hides the failure nor its reason`, () => {
    const s = setup();
    assert.equal(run(s).code, 0);
    const good = published(s);
    writeFileSync(join(s.bin, 'age'), '#!/bin/sh\nexit 6\n', { mode: 0o700 });
    brokenRm(s, pattern);
    writeFileSync(s.alerts, '');
    const r = run(s);
    assert.equal(r.code, 1);
    assert.match(r.output, /could not be removed/);
    assert.equal(alerts(s).length, 1);
    assert.match(alerts(s)[0]!, /nook-backup failed: dump, encryption or digest failed/);
    assert.deepEqual(published(s), good);
    if (pattern.includes('pending')) {
      assert.equal(pendingDirs(s).length, 1);
      assert.match(lockState(s), /^running /);
    }
  });
}

test('a marker that cannot be cleared and an unwritable failure record change nothing else', () => {
  const s = setup();
  const lock = join(s.volume, '.nook-backup.flock');
  writeFileSync(join(s.bin, 'age'), `#!/bin/sh\nchmod 400 ${q(lock)}\nexit 6\n`, { mode: 0o700 });
  symlinkSync(join(s.dir, 'elsewhere'), join(s.volume, '.nook-backup.last-failure'));
  const r = run(s);
  assert.equal(r.code, 1);
  assert.match(r.output, /run marker could not be cleared/);
  assert.match(r.output, /failure record could not be written/);
  assert.match(alerts(s).join(), /nook-backup failed: dump/);
  assert.ok(!existsSync(join(s.dir, 'elsewhere')));
});

test('a cleanup failure after success does not turn it into a failure', () => {
  const s = setup();
  brokenRm(s, '*/nook-backup.*');
  const r = run(s);
  assert.equal(r.code, 0, r.output);
  assert.match(r.output, /temporary files could not be removed/);
  assert.equal(alerts(s).length, 1);
  assert.match(alerts(s)[0]!, /succeeded/);
});

test('preflight and dump failures keep a category and never the database message', () => {
  const secret = 'postgresql://u:SYNTHETIC_PASSWORD@h/db SYNTHETIC_DATABASE_DETAIL';
  for (const [message, category] of [
    ['FATAL: password authentication failed', 'authentication rejected'],
    ['could not connect: Connection refused', 'connection failed'],
    ['SSL error: certificate verify failed', 'TLS verification or negotiation failed'],
    ['ERROR: canceling statement due to statement timeout', 'statement timed out'],
    ['SSL connection has been closed unexpectedly', 'connection ended by the server'],
    [
      'FATAL: terminating connection due to administrator command',
      'connection ended by the server',
    ],
    [
      'canceling statement due to statement timeout Command was: LOCK TABLE public.x',
      'lock wait timed out',
    ],
    ['something new', 'unclassified database error'],
  ]) {
    for (const [match, step] of [
      ['SHOW server_version_num', 'database preflight query failed'],
      ['count(*) FILTER', 'cannot read migration ledger'],
      ['-f ', 'approved privilege verification failed'],
    ]) {
      const s = setup();
      writeFileSync(
        join(s.bin, 'psql'),
        read(join(s.bin, 'psql')).replace(
          'case "$*" in',
          `case "$*" in *${q(match!)}*) echo ${q(`${message} ${secret}`)} >&2; exit 2;; esac\ncase "$*" in`,
        ),
        { mode: 0o700 },
      );
      assert.equal(run(s).code, 1);
      assert.ok(alerts(s).join().includes(`${step} (${category})`), `${alerts(s)} ${step}`);
      assert.ok(!/SYNTHETIC_PASSWORD|postgresql:|DETAIL/.test(alerts(s).join() + failureRecord(s)));
    }
  }
  const s = setup();
  writeFileSync(
    join(s.bin, 'pg_dump'),
    `#!/bin/sh\n[ "$1" != --version ] || { echo 'pg_dump (PostgreSQL) 17.11'; exit 0; }\necho ${q(`canceling statement due to lock timeout ${secret}`)} >&2; exit 1\n`,
    { mode: 0o700 },
  );
  assert.equal(run(s).code, 1);
  assert.match(alerts(s).join(), /dump, encryption or digest failed \(lock wait timed out\)/);
});

test('a lock directory from the previous version, or a symlinked lock path, fails closed', () => {
  const legacy = setup();
  mkdirSync(join(legacy.volume, '.nook-backup.lock'));
  assert.match(run(legacy).output, /lock from an earlier version/);
  assert.ok(existsSync(join(legacy.volume, '.nook-backup.lock')), 'it is never removed for us');
  const linked = setup();
  const target = join(linked.dir, 'elsewhere');
  writeFileSync(target, 'keep');
  symlinkSync(target, join(linked.volume, '.nook-backup.flock'));
  assert.match(run(linked).output, /lock path is not a regular file/);
  assert.equal(read(target), 'keep');
});

const HEADER =
  'backup_filename,backup_timestamp_utc,sha256,size_bytes,backup_execution_id,recorded_by,recorded_at_utc,verification_status,verified_by,notes';
const iso = (hoursAgo: number) =>
  new Date(Date.now() - hoursAgo * 3_600_000).toISOString().replace(/\.\d{3}/, '');
function row(hoursAgo: number, over: Record<string, string> = {}, id = 'a') {
  const taken = iso(hoursAgo);
  const execution = id.repeat(32);
  const values: Record<string, string> = {
    backup_filename: `nook-${taken.replace(/[-:]/g, '')}-${execution}.dump.age`,
    backup_timestamp_utc: taken,
    sha256: 'b'.repeat(64),
    size_bytes: '123',
    backup_execution_id: execution,
    recorded_by: 'synthetic',
    recorded_at_utc: iso(Math.min(hoursAgo, 0)),
    verification_status: 'RECORDED',
    verified_by: '',
    notes: '',
    ...over,
  };
  return HEADER.split(',')
    .map((k) => values[k])
    .join(',');
}
const dir = () => mkdtempSync(join(WORK, 'fresh-'));
function check(content: string | null, limit?: string) {
  const record = join(dir(), 'record.csv');
  if (content !== null) writeFileSync(record, content);
  const r = spawnSync('sh', [FRESHNESS, record, ...(limit ? [limit] : [])], {
    env: { PATH: '/usr/bin:/bin' },
    encoding: 'utf8',
  });
  assert.ok(!r.stderr.includes('Traceback'), r.stderr);
  return r.status;
}
const csv = (...rows: string[]) => [HEADER, ...rows, ''].join('\r\n');

test('missed-run check accepts only well-formed accepted rows', () => {
  assert.equal(check(csv(row(100, {}, 'c'), row(2))), 0);
  assert.equal(check('﻿' + csv(row(2, { notes: '"a, quoted\nnote"' }))), 0);
  assert.equal(check(csv(row(30))), 1);
  assert.equal(check(csv(row(30)), '48'), 0);
  assert.equal(check(csv(row(2), '', ',,,,,,,,,')), 0);
});

test('a failed backup never counts, wherever its FAILED row sits', () => {
  const fine = row(2);
  const failed = fine.replace(',RECORDED,', ',FAILED,');
  assert.equal(check(csv(failed)), 2);
  assert.equal(check(csv(fine, failed)), 2);
  assert.equal(check(csv(failed, fine)), 2);
  assert.equal(check(csv(row(30, {}, 'c'), fine, failed)), 1);
});

test('arbitrary text, malformed rows and inconsistent identity are refused', () => {
  const name = row(2).split(',')[0]!;
  for (const content of [
    `${name}\n`,
    `see ${name} later\n`,
    HEADER + '\n',
    '',
    csv(`${name},FAILED`),
    csv(row(2) + ',extra'),
    csv(row(2, { backup_filename: `x-${name}` })),
    csv(row(2, { backup_filename: name + '.bak' })),
    csv(row(2, { backup_timestamp_utc: iso(3) })),
    csv(row(2, { backup_timestamp_utc: 'yesterday' })),
    csv(row(-48)),
    csv(row(2, { sha256: 'abc' })),
    csv(row(2, { size_bytes: '0' })),
    csv(row(2, { backup_execution_id: 'c'.repeat(32) })),
    csv(row(2, { recorded_by: ' ' })),
    csv(row(2, { recorded_at_utc: iso(50) })),
    csv(row(2, { verification_status: 'recorded' })),
    csv(row(2, { verification_status: 'RESTORE_FAILED' })),
    csv(row(2, { verification_status: '' })),
    csv(row(2), row(2).replace('b'.repeat(64), 'd'.repeat(64))),
    csv(row(2), 'rubbish'),
    csv(row(2, { notes: '"unterminated' })),
  ])
    assert.equal(check(content), 2, JSON.stringify(content.slice(HEADER.length, 400)));
  assert.equal(check(null), 2);
  assert.equal(check(csv(row(2)), 'soon'), 2);
  assert.equal(check(csv(row(2)), 'nan'), 2);
});

// ---------------------------------------------------------------------------------------------------------------
// Notification delivery with the real curl against a stand-in provider on loopback.
const RESPONSES: Record<string, [number, string] | 'hang' | 'garbage'> = {
  ok: [200, 'OK'],
  'ok-newline': [200, 'OK\n'],
  'error-body': [200, '{"ok":false,"error":"rejected"}'],
  empty: [200, ''],
  malformed: [200, '\u0000{{{'],
  'not-found': [200, 'OK (not found)'],
  'rate-limited': [200, 'OK (rate limited)'],
  long: [200, 'OK' + ' x'.repeat(4000)],
  created: [201, 'OK'],
  redirect: [302, 'OK'],
  400: [400, 'OK'],
  500: [500, 'OK'],
  hang: 'hang',
  garbage: 'garbage',
};
let provider: Server | undefined;
let providerPort = 0;
const received: string[] = [];
async function startProvider() {
  if (provider) return;
  provider = createServer((req, res) => {
    const [, kind, mode] = req.url!.split('/');
    received.push(`${kind}/${mode}`);
    req.resume();
    const answer = RESPONSES[mode!] ?? [404, ''];
    if (answer === 'hang') return;
    if (answer === 'garbage') return void req.socket.end('this is not http\r\n\r\n');
    res.writeHead(answer[0], answer[0] === 302 ? { Location: `/${kind}/ok` } : {});
    res.end(answer[1]);
  });
  await new Promise<void>((r) => provider!.listen(0, '127.0.0.1', r));
  providerPort = (provider.address() as { port: number }).port;
}
/** A case that uses the real curl. `refused` addresses a port nothing listens on. */
async function live(heartbeat: string, failure: string, f: Faults = {}) {
  await startProvider();
  const s = setup(f);
  rmSync(join(s.bin, 'curl'));
  const url = (kind: string, mode: string) =>
    `http://127.0.0.1:${mode === 'refused' ? 1 : providerPort}/${kind}/${mode}`;
  s.env.HEARTBEAT_URL = url('heartbeat', heartbeat);
  s.env.BACKUP_FAILURE_URL = url('failure', failure);
  s.env.BACKUP_NOTIFY_TIMEOUT_SECONDS = '2';
  s.env.BACKUP_NOTIFY_ATTEMPTS = '3';
  received.length = 0;
  return s;
}
/** Like run(), without blocking the event loop that serves the provider. */
function start(s: Case, extra: Record<string, string> = {}) {
  const child = spawn('bash', [BACKUP], { env: { ...s.env, ...extra }, detached: true });
  let output = '';
  child.stdout.on('data', (d) => (output += d));
  child.stderr.on('data', (d) => (output += d));
  const began = Date.now();
  const done = new Promise<{ code: number | null; output: string; ms: number }>((resolve) =>
    child.on('close', (code) => resolve({ code, output, ms: Date.now() - began })),
  );
  return { child, done, output: () => output };
}
const count = (prefix: string) => received.filter((r) => r.startsWith(prefix)).length;
async function until(condition: () => boolean, label: string) {
  for (let n = 0; n < 3000 && !condition(); n++) await wait(10);
  assert.ok(condition(), `never happened: ${label}`);
}

test('N-3: only the configured status together with the configured body counts as delivered', async () => {
  for (const mode of [...Object.keys(RESPONSES), 'refused']) {
    const good = mode === 'ok' || mode === 'ok-newline';
    const beat = await start(await live(mode, 'ok')).done;
    assert.equal(beat.code, good ? 0 : 1, `heartbeat ${mode}: ${beat.output}`);
    if (mode === 'redirect') assert.equal(count('heartbeat/ok'), 0, 'the redirect was followed');
    const s = await live('ok', mode, { ageFail: true });
    const failed = await start(s).done;
    assert.equal(failed.code, 1);
    assert.equal(/failure notification could not be sent/.test(failed.output), !good, mode);
    assert.equal(/notification not delivered/.test(failureRecord(s)), !good, mode);
    assert.match(failureRecord(s), /reason=dump, encryption or digest failed/);
    assert.ok(!/127\.0\.0\.1/.test(failed.output), 'the address was printed');
  }
});

test('N-3: a missing or non-2xx success contract stops the run before it starts', async () => {
  for (const over of [
    { BACKUP_NOTIFY_SUCCESS_STATUS: '' },
    { BACKUP_NOTIFY_SUCCESS_BODY: '' },
    { BACKUP_NOTIFY_SUCCESS_BODY: '   ' },
    { BACKUP_NOTIFY_SUCCESS_STATUS: '302' },
    { BACKUP_NOTIFY_SUCCESS_STATUS: '2xx' },
  ]) {
    const s = await live('ok', 'ok');
    const r = await start(s, over as Record<string, string>).done;
    assert.equal(r.code, 1);
    assert.match(r.output, /success contract is not configured/);
    assert.deepEqual(published(s), []);
  }
});

test('N-1: a failed timeout or termination notice is always detected', async () => {
  for (const mode of ['500', 'refused']) {
    for (const stubborn of [false, true]) {
      const s = await live('ok', mode);
      hang(s, stubborn);
      s.env.BACKUP_STOP_GRACE_SECONDS = '4';
      const r = await start(s, { BACKUP_MAX_SECONDS: '8' }).done;
      assert.equal(r.code, 1);
      assert.match(
        r.output,
        /failure notification could not be sent/,
        `timeout ${mode} ${stubborn}`,
      );
      assert.match(failureRecord(s), /reason=timed out after 8 seconds during dump/);
      assert.match(failureRecord(s), /failure notification not delivered/);
      const t = await live('ok', mode);
      hang(t, stubborn);
      t.env.BACKUP_STOP_GRACE_SECONDS = '4';
      const job = start(t);
      await until(() => read(t.calls).includes('age'), 'encryption');
      job.child.kill('SIGTERM');
      const k = await job.done;
      assert.equal(k.code, 1);
      assert.match(
        k.output,
        /failure notification could not be sent/,
        `signal ${mode} ${stubborn}`,
      );
      assert.match(failureRecord(t), /failure notification not delivered/);
    }
  }
});

test('N-2: timeouts and failures get the configured attempts; a signal gets one', async () => {
  for (const attempts of ['1', '3']) {
    const s = await live('ok', '500');
    hang(s);
    await start(s, { BACKUP_MAX_SECONDS: '8', BACKUP_NOTIFY_ATTEMPTS: attempts }).done;
    assert.equal(count('failure/'), Number(attempts), 'timeout');
  }
  const s = await live('ok', '500', { ageFail: true });
  await start(s).done;
  assert.equal(count('failure/'), 3, 'ordinary failure');
  const t = await live('ok', '500');
  hang(t);
  const job = start(t);
  await until(() => read(t.calls).includes('age'), 'encryption');
  job.child.kill('SIGTERM');
  await job.done;
  assert.equal(count('failure/'), 1, 'signal');
});

test('N-4: SIGTERM during an attempt or a retry pause ends the run promptly and keeps the record', async () => {
  for (const [stage, over, ready] of [
    ['attempt in progress', { BACKUP_NOTIFY_TIMEOUT_SECONDS: '30' }, 'hang'],
    ['pause between retries', { BACKUP_NOTIFY_RETRY_SECONDS: '30' }, '500'],
  ] as const) {
    const s = await live('ok', ready, { ageFail: true });
    const job = start(s, over);
    await until(() => count('failure/') === 1, stage);
    const signalled = Date.now();
    job.child.kill('SIGTERM');
    const r = await job.done;
    assert.equal(r.code, 1);
    assert.ok(Date.now() - signalled < 9000, `${stage}: ${Date.now() - signalled} ms`);
    assert.match(r.output, /terminated while notifying/);
    assert.equal(count('failure/'), 2, 'one short attempt after the signal');
    assert.match(failureRecord(s), /reason=dump, encryption or digest failed/);
    assert.match(failureRecord(s), /not delivered/);
  }
});

test('N-4: a second SIGTERM abandons the short attempt too', async () => {
  const s = await live('ok', 'hang', { ageFail: true });
  const job = start(s, { BACKUP_NOTIFY_TIMEOUT_SECONDS: '30' });
  await until(() => count('failure/') === 1, 'first attempt');
  job.child.kill('SIGTERM');
  await until(() => count('failure/') === 2, 'short attempt');
  const signalled = Date.now();
  job.child.kill('SIGTERM');
  assert.equal((await job.done).code, 1);
  assert.ok(Date.now() - signalled < 2000);
});

test('N-4: SIGTERM while the heartbeat or the unfinished-run notice is being sent', async () => {
  const s = await live('hang', 'ok');
  const job = start(s, { BACKUP_NOTIFY_TIMEOUT_SECONDS: '30' });
  await until(() => count('heartbeat/') === 1, 'heartbeat');
  const signalled = Date.now();
  job.child.kill('SIGTERM');
  const r = await job.done;
  assert.ok(Date.now() - signalled < 9000);
  assert.match(r.output, /terminated by SIGTERM during heartbeat/);
  assert.equal(published(s).length, 1);
  const t = await live('ok', 'hang');
  writeFileSync(join(t.volume, '.nook-backup.flock'), 'running 1\n');
  const next = start(t, { BACKUP_NOTIFY_TIMEOUT_SECONDS: '30' });
  await until(() => count('failure/') === 1, 'unfinished-run notice');
  const again = Date.now();
  next.child.kill('SIGTERM');
  assert.equal((await next.done).code, 1);
  assert.ok(Date.now() - again < 9000);
  assert.deepEqual(published(t), []);
});

/** After an interrupted start: whatever happened, the lock is free and the next run succeeds. */
function assertRecoverable(s: Case) {
  unhang(s);
  const next = run(s);
  assert.equal(next.code, 0, next.output);
}

test('N-5: signals sent immediately after the process is created leave nothing behind', async () => {
  for (const delay of [0, 5, 20, 40, 70, 110, 160, 250, 400, 700]) {
    const s = setup();
    const pids = hang(s);
    const job = start(s, { BACKUP_MAX_SECONDS: '20' });
    await wait(delay);
    job.child.kill('SIGTERM');
    const r = await job.done;
    assert.notEqual(r.code, 0, `delay ${delay}`);
    assert.ok(r.ms < 15000, `delay ${delay}: the signal was lost (${r.ms} ms)`);
    await wait(300);
    assertGone(pids);
    assert.deepEqual(published(s), []);
    assertRecoverable(s);
  }
});

/** Runs the supervisor with a SIGKILL injected at one step of its own start-up. */
function killAt(s: Case, point: string) {
  const jobPid = join(s.dir, 'job-pid');
  const prelude = join(s.dir, 'prelude.py');
  writeFileSync(
    prelude,
    [
      'import os,signal,subprocess,sys',
      `POINT=${JSON.stringify(point)}`,
      'def die(at):',
      ' if POINT==at: os.kill(os.getpid(),signal.SIGKILL)',
      'class Popen(subprocess.Popen):',
      ' def __init__(self,args,**kw):',
      "  job=args[0]=='bash'",
      "  if job: die('before-job')",
      '  super().__init__(args,**kw)',
      `  if job: open(${JSON.stringify(jobPid)},'w').write(str(self.pid)); die('after-job')`,
      'subprocess.Popen=Popen',
      '_fork,_write,_read=os.fork,os.write,os.read',
      'def fork():',
      ' pid=_fork()',
      " if pid: die('after-guard-fork')",
      ' return pid',
      'def read(fd,n):',
      ' data=_read(fd,n)',
      " if data==b'1': die('after-guard-ready')",
      ' return data',
      'def write(fd,data):',
      " if data==b'go\\n': die('before-gate')",
      ' n=_write(fd,data)',
      " if data==b'go\\n': die('after-gate')",
      ' return n',
      'os.fork,os.read,os.write=fork,read,write',
      'code=sys.argv[1];sys.argv=["-c",sys.argv[2]]',
      "exec(compile(code,'<supervisor>','exec'),{'__name__':'__main__'})",
    ].join('\n'),
  );
  writeFileSync(
    join(s.bin, 'python3'),
    `#!/bin/sh\ncase "$#:$3" in "4:import signal"*|"4:"*"One reaper"*) exec /usr/bin/python3 -I ${q(prelude)} "$3" "$4";; esac\nexec /usr/bin/python3 "$@"\n`,
    { mode: 0o700 },
  );
  return jobPid;
}

for (const point of [
  'before-job',
  'after-job',
  'after-guard-fork',
  'after-guard-ready',
  'before-gate',
  'after-gate',
]) {
  test(`N-6: supervisor killed ${point} leaves no process, no lock and a working next run`, async () => {
    const s = setup();
    const pids = hang(s);
    const jobPid = killAt(s, point);
    const job = start(s);
    const exit = new Promise((resolve) => job.child.on('exit', (_, signal) => resolve(signal)));
    assert.equal(await exit, 'SIGKILL', 'the injection point was not reached');
    await wait(1500);
    if (point !== 'before-job')
      assert.throws(() => process.kill(-Number(read(jobPid)), 0), 'the job group survived');
    assertGone(pids);
    if (point !== 'after-gate') assert.equal(read(s.calls), '', 'an unguarded job did work');
    assert.deepEqual(published(s), []);
    rmSync(join(s.bin, 'python3'));
    assertRecoverable(s);
  });
}

// ------------------------------------------------------------------ V2.5d: run reporting (best effort, never changes the result)
const REPORT_TOKEN = 'report-token-0123456789-abcdefghijklmnopqrstuv';
interface Received {
  auth: string | undefined;
  body: Record<string, unknown>;
}
async function receiver(mode: 'ok' | 'hang' | 'reject') {
  const requests: Received[] = [];
  const server = createServer((req, res) => {
    let data = '';
    req.on('data', (chunk) => (data += chunk));
    req.on('end', () => {
      requests.push({ auth: req.headers.authorization, body: JSON.parse(data || '{}') });
      if (mode === 'hang') return; // never answers
      res.statusCode = mode === 'reject' ? 401 : 200;
      res.end('{}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://127.0.0.1:${port}/api/v1/internal/backup-reports`,
    requests,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
/** The synchronous runner would block the receiver, so reporting tests run the job asynchronously. */
function runAsync(s: Case, extra: Record<string, string> = {}, ms = 30000) {
  return new Promise<{ code: number | null; output: string; ms: number }>((resolve) => {
    const started = Date.now();
    const child = spawn('bash', [BACKUP], { env: { ...s.env, ...extra } });
    let output = '';
    child.stdout.on('data', (d) => (output += d));
    child.stderr.on('data', (d) => (output += d));
    const timer = setTimeout(() => child.kill('SIGKILL'), ms);
    child.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, output, ms: Date.now() - started });
    });
  });
}
const reporting = (url: string, extra: Record<string, string> = {}) => ({
  BACKUP_REPORT_URL: url,
  BACKUP_REPORT_TOKEN: REPORT_TOKEN,
  BACKUP_REPORT_TIMEOUT_SECONDS: '1',
  BACKUP_REPORT_WAIT_SECONDS: '4',
  ...extra,
});

test('a successful run reports its start and its finish with the real artifact facts, and the token never reaches the output', async () => {
  const s = setup();
  const server = await receiver('ok');
  try {
    const r = await runAsync(s, reporting(server.url, { BACKUP_RUN_TRIGGER: 'SCHEDULED' }));
    assert.equal(r.code, 0, r.output);
    assert.ok(
      !r.output.includes(REPORT_TOKEN) && !r.output.includes(server.url),
      'the token and the address stay out of the output',
    );
    const [first, second] = [...server.requests].sort(
      (a, b) => (a.body.phase === 'START' ? -1 : 1) - (b.body.phase === 'START' ? -1 : 1),
    );
    assert.ok(server.requests.every((q) => q.auth === `Bearer ${REPORT_TOKEN}`));
    assert.deepEqual(
      [first!.body.phase, second!.body.phase, first!.body.runId === second!.body.runId],
      ['START', 'FINISH', true],
    );
    const name = published(s)[0]!;
    const digest = /sha256=([0-9a-f]{64})/.exec(r.output)![1];
    const finish = second!.body;
    assert.deepEqual(
      [
        finish.status,
        finish.type,
        finish.trigger,
        finish.artifactReference,
        finish.artifactSha256,
        finish.integrity,
        finish.encryption,
        finish.sizeBytes,
      ],
      [
        'SUCCESS',
        'DATABASE',
        'SCHEDULED',
        name,
        digest,
        'VERIFIED',
        'ENCRYPTED',
        'SYNTHETIC_DUMP'.length,
      ],
    );
    assert.ok(!('failureCategory' in finish));
    assert.ok(!JSON.stringify(server.requests).includes('SYNTHETIC_PASSWORD'));
  } finally {
    server.close();
  }
});

test('with no trigger given the report leaves it unknown rather than guessing', async () => {
  const s = setup();
  const server = await receiver('ok');
  try {
    assert.equal((await runAsync(s, reporting(server.url))).code, 0);
    assert.ok(server.requests.every((q) => !('trigger' in q.body)));
  } finally {
    server.close();
  }
});

test('a reporting outage changes nothing: the backup is published, the heartbeat is sent, the exit is 0, and one warning says so', async () => {
  const s = setup();
  const r = await runAsync(s, reporting('http://127.0.0.1:1/api/v1/internal/backup-reports'));
  assert.equal(r.code, 0, r.output);
  assert.equal(published(s).length, 1);
  assert.equal(alerts(s).length, 1, 'only the heartbeat');
  assert.match(
    r.output,
    /WARNING: the run report was not delivered; the backup itself is unaffected/,
  );
  assert.ok(!r.output.includes(REPORT_TOKEN));
});

test('a reporting API that never answers costs a bounded wait, not the backup', async () => {
  const s = setup();
  const server = await receiver('hang');
  try {
    const r = await runAsync(s, reporting(server.url));
    assert.equal(r.code, 0, r.output);
    assert.equal(published(s).length, 1);
    assert.ok(r.ms < 15000, `the run took ${r.ms} ms`);
    assert.match(r.output, /not delivered/);
  } finally {
    server.close();
  }
});

test('an API that refuses the report (wrong token, say) is not retried and does not affect the backup', async () => {
  const s = setup();
  const server = await receiver('reject');
  try {
    const r = await runAsync(s, reporting(server.url));
    assert.equal(r.code, 0, r.output);
    assert.equal(published(s).length, 1);
    assert.equal(
      server.requests.filter((q) => q.body.phase === 'FINISH').length,
      1,
      'a refusal is final',
    );
  } finally {
    server.close();
  }
});

test('a failed backup is reported failed, with a fixed category and no raw error text, and its failure alert is still sent', async () => {
  const s = setup({ dumpFail: true });
  const server = await receiver('ok');
  try {
    const r = await runAsync(s, reporting(server.url));
    assert.equal(r.code, 1, 'the true exit status is unchanged');
    assert.equal(published(s).length, 0);
    const finish = server.requests.find((q) => q.body.phase === 'FINISH')!.body;
    assert.deepEqual(
      [finish.status, finish.failureCategory, finish.artifactReference],
      ['FAILED', 'DUMP_OR_ENCRYPTION_FAILED', undefined],
    );
    assert.ok(!JSON.stringify(server.requests).includes('SYNTHETIC_DATABASE_DETAIL'));
    assert.equal(
      alerts(s).filter((a) => a.includes('FAILURE')).length,
      1,
      'the existing failure alert is sent as before',
    );
  } finally {
    server.close();
  }
});

test('a heartbeat failure after publication is a failed run that still reports the published artifact and its checks', async () => {
  const s = setup({ curlFail: 'heartbeat' });
  const server = await receiver('ok');
  try {
    const r = await runAsync(s, reporting(server.url));
    assert.equal(r.code, 1);
    assert.equal(published(s).length, 1, 'the backup is kept');
    const finish = server.requests.find((q) => q.body.phase === 'FINISH')!.body;
    assert.deepEqual(
      [
        finish.status,
        finish.failureCategory,
        finish.artifactReference,
        finish.integrity,
        finish.encryption,
      ],
      ['FAILED', 'NOTIFICATION_FAILED', published(s)[0], 'VERIFIED', 'ENCRYPTED'],
    );
  } finally {
    server.close();
  }
});

test('an unacceptable report address or a short token is ignored with a warning, and the backup runs normally', async () => {
  for (const extra of [
    { BACKUP_REPORT_URL: 'http://example.com/x', BACKUP_REPORT_TOKEN: REPORT_TOKEN },
    { BACKUP_REPORT_URL: 'https://api.example.test/x?token=1', BACKUP_REPORT_TOKEN: REPORT_TOKEN },
    { BACKUP_REPORT_URL: 'https://api.example.test/x', BACKUP_REPORT_TOKEN: 'short' },
  ]) {
    const s = setup();
    const r = await runAsync(s, extra);
    assert.equal(r.code, 0, r.output);
    assert.equal(published(s).length, 1);
    assert.match(
      r.output,
      /WARNING: (the run report address is not acceptable|run reporting is not configured correctly)/,
    );
    assert.ok(!r.output.includes(REPORT_TOKEN));
  }
});

test('without reporting settings nothing changes: no request, no warning', async () => {
  const s = setup();
  const r = await runAsync(s);
  assert.equal(r.code, 0, r.output);
  assert.ok(!/report/i.test(r.output.replace(/Backup published.*/g, '')), r.output);
});
