import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';

// UNIT TESTS ONLY: psql, pg_dump, pg_restore and age below are stand-ins. They never
// contact a database or encrypt data. Files, hashes, locks and publication/retention are real,
// synthetic and restricted to freshly created temporary directories. No environment files are read.
const ROOT = new URL('../../../', import.meta.url).pathname.replace(/\/$/, '');
const KIT = join(ROOT, 'docs/production/deploy-kit');
const BACKUP = join(KIT, 'backup/backup.sh');
const RESTORE = join(ROOT, 'scripts/ops/restore-age-artifact.sh');
const PYTHON = '/usr/bin/python3';
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'backup-security-unit-')));
const UUID = '13572468-1234-4321-abcd-123456789abc';
const CLUSTER = '7450000000000000001';
const STARTED = '2026-12-01 00:00:00+00';
const TARGET = 'nook_restore_drill_unit';
const STAMP = '20261203T020000Z';
const PRIVATE = 'SYNTHETIC_PRIVATE_ROW_VALUE';
const ADMIN_SECRET = 'SYNTHETIC_ADMIN_PASSWORD';
const OWNER_SECRET = 'SYNTHETIC_OWNER_PASSWORD';
const KEY_CANARY = 'SYNTHETIC_IDENTITY_CONTENT';
const q = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
const read = (p: string) => (existsSync(p) ? readFileSync(p, 'utf8') : '');
const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
const fresh = () => mkdtempSync(join(WORK, 'case-'));
function shim(bin: string, name: string, body: string) {
  writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o700 });
}
function cleanProbe(log: string) {
  return `for v in PGHOSTADDR PGSERVICE PGSERVICEFILE PGSYSCONFDIR PGSSLKEY PGSSLCERT DRILL_ADMIN_URL DRILL_RESTORE_URL BACKUP_DB_PASSWORD UNRELATED_TOKEN; do
 eval 'present=\${'$v'+x}'
 [ -z "$present" ] || { echo UNSAFE_ENV >> ${q(log)}; exit 96; }
done
[ "$PGPASSFILE" = /dev/null ] || exit 96`;
}
interface Config {
  missing?: boolean;
  ledger?: string;
  migration?: string;
  server?: string;
  verify?: string;
  verifyFail?: boolean;
  unsafe?: boolean;
  dumpFail?: boolean;
  ageFail?: boolean;
  ageDelay?: number;
  interrupted?: boolean;
  id?: string;
  publishFail?: boolean;
  uuid?: string;
  cluster?: string;
  elevated?: boolean;
  restoreFail?: boolean;
  restoreLedger?: string;
  cleanupMismatch?: boolean;
}
function backupSetup(c: Config = {}) {
  const dir = fresh();
  const bin = join(dir, 'bin');
  const volume = join(dir, 'volume');
  mkdirSync(bin);
  mkdirSync(volume);
  const log = join(dir, 'calls');
  shim(
    bin,
    'psql',
    `${cleanProbe(log)}
echo "psql $*" >> ${q(log)}
case "$*" in
 *'-f '*) ${c.verifyFail ? 'exit 5' : `printf '%s' ${q(c.verify ?? '')}`};;
 *'SHOW server_version_num'*) echo ${q(c.server ?? '170011')};;
 *to_regclass*) echo ${c.missing ? 'f' : 't'};;
 *'SELECT migration_name'*) printf '%s\\n' ${q(c.migration ?? '20261201_unit')};;
 *'count(*) FILTER'*) echo ${q(c.ledger ?? '2|0')};;
 *'SELECT EXISTS'*) echo ${c.unsafe ? 't' : 'f'};;
 *) exit 97;;
esac`,
  );
  shim(
    bin,
    'pg_dump',
    `[ "$1" != --version ] || { echo 'pg_dump (PostgreSQL) 17.11'; exit 0; }
${cleanProbe(log)}
echo pg_dump >> ${q(log)}
${c.dumpFail ? 'exit 5' : 'printf SYNTHETIC_DUMP'}`,
  );
  shim(
    bin,
    'age',
    `test -z "\${DRILL_ADMIN_URL+x}" && test -z "\${BACKUP_DB_PASSWORD+x}" || exit 96
echo age >> ${q(log)}
${c.ageDelay ? `sleep ${c.ageDelay}` : ''}
${c.ageFail ? `echo ${q(PRIVATE)} >&2; exit 6` : 'cat'}
${c.interrupted ? 'kill -TERM "$PPID"; exit 7' : ''}`,
  );
  const publicationFailure = [
    'import os,sys,pathlib',
    'sys.argv=sys.argv[1:]',
    'def interrupted(src,dst):',
    ' assert len(list(pathlib.Path(src).iterdir()))==2',
    ` open(${JSON.stringify(log)},'a').write('PAIR_STAGED_BEFORE_INTERRUPT\\n')`,
    " raise OSError('synthetic publication interruption')",
    'os.rename=interrupted',
    "exec(compile(sys.stdin.read(), '<synthetic-publication>', 'exec'))",
  ].join('\n');
  shim(
    bin,
    'python3',
    `${c.id ? `[ "$1" != -c ] || case "$2" in *'secrets.token_hex'*) echo ${q(c.id)}; exit 0;; esac` : ''}
${c.publishFail ? `[ "$2" != publish ] || exec ${PYTHON} -c ${q(publicationFailure)} "$@"` : ''}
exec ${PYTHON} "$@"`,
  );
  shim(bin, 'date', `echo '${STAMP} 4 03'`);
  const env: Record<string, string> = {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: dir,
    BACKUP_TMPDIR: dir,
    BACKUP_DIR: volume,
    BACKUP_ALLOW_UNMOUNTED: '1',
    BACKUP_DB_HOST: '127.0.0.1',
    BACKUP_DB_NAME: 'synthetic',
    BACKUP_DB_USER: 'nook_backup',
    BACKUP_DB_PASSWORD: OWNER_SECRET,
    DB_CA_PEM: 'SYNTHETIC_PUBLIC_CA',
    AGE_RECIPIENTS: 'age1synthetic',
    BACKUP_EXPECTED_MIGRATIONS_SHA256: sha('20261201_unit\n'),
  };
  return { dir, bin, volume, log, env };
}
function backup(s = backupSetup(), extra: Record<string, string | undefined> = {}) {
  const r = spawnSync('bash', [BACKUP], {
    env: { ...s.env, ...extra },
    encoding: 'utf8',
    timeout: 20000,
  });
  const output = `${r.stdout}${r.stderr}`;
  assert.ok(!output.includes(OWNER_SECRET) && !output.includes(PRIVATE));
  return { code: r.status, output };
}
function bundles(volume: string) {
  const tier = join(volume, 'daily');
  return existsSync(tier)
    ? readdirSync(tier)
        .filter((n) => n.startsWith('nook-'))
        .sort()
    : [];
}
function seed(volume: string, stamp: string, id: string) {
  const name = `nook-${stamp}-${id}`;
  const dir = join(volume, 'daily', name);
  mkdirSync(dir, { recursive: true });
  const a = `${name}.dump.age`;
  const data = 'SYNTHETIC_OLD';
  writeFileSync(join(dir, a), data);
  writeFileSync(
    join(dir, `${a}.manifest.json`),
    JSON.stringify({
      object: `daily/${name}/${a}`,
      bytes: data.length,
      sha256: sha(data),
      server_version: '17',
      migrations: 2,
      taken_at: stamp,
    }),
  );
  return name;
}

test('F7/preflight: schema-less, unfinished and stale release ledgers fail before pg_dump', () => {
  for (const c of [
    { missing: true },
    { ledger: '0|0' },
    { ledger: '2|1' },
    { ledger: 'garbage' },
    { migration: 'old' },
    { server: '180003' },
  ]) {
    const s = backupSetup(c);
    const r = backup(s);
    assert.equal(r.code, 1, r.output);
    assert.ok(!read(s.log).split('\n').includes('pg_dump'));
    assert.deepEqual(bundles(s.volume), []);
  }
});
test('F7: the unchanged approved verifier and universal restrictions reject drift', () => {
  for (const drift of [
    'table residents: nook_backup UNEXPECTED UPDATE',
    'nook_backup owns relation arbitrary',
    'nook_backup is a member of pg_write_all_data',
    'role nook_backup has attribute superuser',
  ]) {
    const s = backupSetup({ verify: drift });
    const r = backup(s);
    assert.equal(r.code, 1);
    assert.match(r.output, /privilege verification/);
    assert.ok(!read(s.log).split('\n').includes('pg_dump'));
  }
  for (const c of [{ verifyFail: true }, { unsafe: true }]) {
    const s = backupSetup(c);
    assert.equal(backup(s).code, 1);
    assert.ok(!read(s.log).split('\n').includes('pg_dump'));
  }
  const script = read(BACKUP);
  for (const token of [
    '../verify_privileges.sql',
    'pg_auth_members',
    'pg_database',
    'pg_namespace',
    'pg_class',
    'pg_proc',
    'has_sequence_privilege',
    'has_schema_privilege',
  ])
    assert.ok(script.includes(token));
});
test('storage approval and mounted destination remain mandatory outside local rehearsals', () => {
  const s = backupSetup();
  for (const env of [
    { BACKUP_ALLOW_UNMOUNTED: '0' },
    { BACKUP_DB_HOST: 'remote.invalid' },
    {
      BACKUP_ALLOW_UNMOUNTED: '0',
      BACKUP_STORAGE_APPROVAL: 'unit',
      RAILWAY_VOLUME_MOUNT_PATH: s.volume,
    },
  ]) {
    assert.equal(backup(s, env).code, 1);
    assert.equal(read(s.log), '');
  }
});
test('F5: two backups in the same second have unique complete restricted pairs', () => {
  const s = backupSetup();
  assert.equal(backup(s).code, 0);
  assert.equal(backup(s).code, 0);
  const names = bundles(s.volume);
  assert.equal(names.length, 2);
  assert.notEqual(names[0], names[1]);
  for (const name of names) {
    const dir = join(s.volume, 'daily', name);
    const a = `${name}.dump.age`;
    assert.deepEqual(readdirSync(dir).sort(), [a, `${a}.manifest.json`].sort());
    const m = JSON.parse(read(join(dir, `${a}.manifest.json`)));
    assert.equal(m.sha256, sha(read(join(dir, a))));
    assert.equal(m.bytes, read(join(dir, a)).length);
    assert.equal(statSync(dir).mode & 0o777, 0o700);
    for (const f of readdirSync(dir)) assert.equal(statSync(join(dir, f)).mode & 0o777, 0o600);
  }
});
test('F5: artifact or manifest collision preserves existing files', () => {
  for (const filename of ['artifact', 'manifest']) {
    const id = 'a'.repeat(32);
    const s = backupSetup({ id });
    const name = `nook-${STAMP}-${id}`;
    const dir = join(s.volume, 'daily', name);
    mkdirSync(dir, { recursive: true });
    const f = join(
      dir,
      filename === 'artifact' ? `${name}.dump.age` : `${name}.dump.age.manifest.json`,
    );
    writeFileSync(f, 'KEEP_SYNTHETIC');
    const r = backup(s);
    assert.equal(r.code, 1);
    assert.match(r.output, /collision/);
    assert.equal(read(f), 'KEEP_SYNTHETIC');
    assert.equal(readdirSync(dir).length, 1);
  }
});
test('F5: a concurrent writer fails before dump while the lock holder completes', async () => {
  const s = backupSetup({ ageDelay: 1 });
  const child = spawn('bash', [BACKUP], { env: s.env, stdio: 'ignore' });
  const done = new Promise<number | null>((resolve) => child.on('exit', resolve));
  for (let n = 0; n < 200 && !read(s.log).split('\n').includes('age'); n++)
    await new Promise((r) => setTimeout(r, 10));
  const second = backup(s);
  assert.equal(second.code, 1);
  assert.match(second.output, /writer|lock/);
  assert.equal(await done, 0);
  assert.equal(bundles(s.volume).length, 1);
});
test('F5/F4: encryption, dump, publication and interrupted-write failures publish no recovery point', () => {
  for (const c of [
    { ageFail: true },
    { dumpFail: true },
    { publishFail: true },
    { interrupted: true },
  ]) {
    const s = backupSetup(c);
    assert.notEqual(backup(s).code, 0);
    assert.deepEqual(bundles(s.volume), []);
    if (c.publishFail) assert.ok(read(s.log).includes('PAIR_STAGED_BEFORE_INTERRUPT'));
    assert.ok(!existsSync(join(s.volume, '.nook-backup.lock')));
    if (existsSync(join(s.volume, 'daily')))
      assert.deepEqual(readdirSync(join(s.volume, 'daily')), []);
  }
});
test('F8: rollback retains exactly keep=2 including the just-created recovery point', () => {
  const s = backupSetup();
  for (let i = 1; i <= 5; i++) seed(s.volume, `2027010${i}T020000Z`, String(i).repeat(32));
  const r = backup(s, { BACKUP_KEEP_DAILY: '2' });
  assert.equal(r.code, 0, r.output);
  const names = bundles(s.volume);
  assert.equal(names.length, 2);
  assert.ok(names.some((n) => n.startsWith(`nook-${STAMP}`)));
  assert.ok(names.some((n) => n.includes('20270105')));
});
test('F8: keep=1, fewer-than-limit and invalid boundaries', () => {
  const s = backupSetup();
  seed(s.volume, '20270105T020000Z', 'a'.repeat(32));
  assert.equal(backup(s, { BACKUP_KEEP_DAILY: '1' }).code, 0);
  assert.equal(bundles(s.volume).length, 1);
  const few = backupSetup();
  assert.equal(backup(few, { BACKUP_KEEP_DAILY: '3' }).code, 0);
  assert.equal(bundles(few.volume).length, 1);
  for (const value of ['0', '-1', '1.5', 'abc', '3651'])
    assert.equal(backup(backupSetup(), { BACKUP_KEEP_DAILY: value }).code, 1);
});
test('F8: daily/weekly/monthly tiers enforce their own exact limits', () => {
  const s = backupSetup();
  shim(s.bin, 'date', `echo '${STAMP} 7 01'`);
  for (let i = 1; i <= 3; i++) {
    const name = seed(s.volume, `2027010${i}T020000Z`, String(i).repeat(32));
    for (const tier of ['weekly', 'monthly']) {
      const dir = join(s.volume, tier, name);
      mkdirSync(dir, { recursive: true });
      const a = `${name}.dump.age`;
      const data = 'SYNTHETIC_OLD';
      writeFileSync(join(dir, a), data);
      writeFileSync(
        join(dir, `${a}.manifest.json`),
        JSON.stringify({
          object: `${tier}/${name}/${a}`,
          bytes: data.length,
          sha256: sha(data),
          server_version: '17',
          migrations: 2,
          taken_at: `2027010${i}T020000Z`,
        }),
      );
    }
  }
  const r = backup(s, {
    BACKUP_KEEP_DAILY: '1',
    BACKUP_KEEP_WEEKLY: '2',
    BACKUP_KEEP_MONTHLY: '3',
  });
  assert.equal(r.code, 0, r.output);
  assert.equal(bundles(s.volume).length, 1);
  assert.equal(readdirSync(join(s.volume, 'weekly')).length, 2);
  assert.equal(readdirSync(join(s.volume, 'monthly')).length, 3);
});

function restoreSetup(c: Config = {}) {
  const dir = fresh();
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const socket = join(dir, `nook-disposable-${UUID}`);
  mkdirSync(socket, { mode: 0o700 });
  const log = join(dir, 'calls');
  const out = join(dir, 'report');
  const artifact = join(dir, `nook-${STAMP}.dump.age`);
  const manifest = `${artifact}.manifest.json`;
  const identity = join(dir, 'identity.txt');
  writeFileSync(artifact, 'SYNTHETIC_CIPHERTEXT');
  writeFileSync(identity, KEY_CANARY, { mode: 0o600 });
  const info = {
    object: `daily/${basename(artifact)}`,
    bytes: statSync(artifact).size,
    sha256: sha(read(artifact)),
    server_version: '17',
    migrations: 2,
    taken_at: STAMP,
  };
  writeFileSync(manifest, JSON.stringify(info));
  const guard = cleanProbe(log);
  shim(
    bin,
    'psql',
    `${guard}
echo "psql[$PGUSER@$PGDATABASE] $*" >> ${q(log)}
case "$*" in
 *'FROM pg_control_system()'*) echo '${c.uuid ?? UUID}|${c.cluster ?? CLUSTER}|${STARTED}|t|synthetic_admin|postgres';;
 *'pg_postmaster_start_time()'*) echo "${c.uuid ?? UUID}|${STARTED}|t|nook_migrator|$PGDATABASE|${c.elevated ? 't' : 'f'}";;
 *'SHOW server_version_num'*) echo '170011';;
 *'count(*) FROM pg_database'*) echo 0;;
 *'SELECT oid::text,shobj_description'*) ${c.cleanupMismatch ? 'echo WRONG_IDENTITY' : `${PYTHON} -c 'import json; d=json.load(open(${JSON.stringify(join(out, 'receipt.json'))})); print("42|nook-disposable:"+d["uuid"]+":"+d["cluster"]+":"+d["run"]+"|nook_migrator")'`};;
 *'SELECT oid::text FROM pg_database'*) echo 42;;
 *'-f '*) case "$*" in *verify_privileges.sql*) printf '%s' ${q(c.verify ?? '')};; esac;;
 *'_prisma_migrations'*) echo ${q(c.restoreLedger ?? '2|0')};;
 *'CREATE DATABASE'*|*'COMMENT ON DATABASE'*|*REVOKE*|*GRANT*|*'DROP DATABASE'*) ;;
 *) exit 97;;
esac`,
  );
  shim(
    bin,
    'pg_restore',
    `[ "$1" != --version ] || { echo 'pg_restore (PostgreSQL) 17.11'; exit 0; }
${guard}
[ "$PGUSER" = nook_migrator ] && [ "$PGPASSWORD" = ${q(OWNER_SECRET)} ] || exit 94
echo "archive[$PGUSER] $*" >> ${q(log)}
cat > ${q(join(dir, 'received'))}
${c.restoreFail ? `echo 'pg_restore: error: ${PRIVATE}' >&2; echo 'CONTEXT: ${PRIVATE}' >&2; exit 7` : ''}`,
  );
  shim(
    bin,
    'age',
    `[ -z "\${PGPASSWORD+x}" ] && [ -z "\${DRILL_ADMIN_URL+x}" ] && [ -z "\${DRILL_RESTORE_URL+x}" ] || exit 94
echo age >> ${q(log)}
# Real age reads the identity (age -d -i PATH) first; exiting without doing so breaks the writer's pipe.
cat "$3" > /dev/null
${c.ageFail ? `echo 'age: ${PRIVATE}' >&2; exit 6` : 'printf SYNTHETIC_DECRYPTED_PAYLOAD'}`,
  );
  const url = (user: string, password: string) =>
    `postgresql://${user}:${password}@/postgres?host=${encodeURIComponent(socket)}&port=55432`;
  const env: Record<string, string> = {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: dir,
    DRILL_ADMIN_URL: url('synthetic_admin', ADMIN_SECRET),
    DRILL_RESTORE_URL: url('nook_migrator', OWNER_SECRET),
  };
  const args = [
    '--cluster-id',
    CLUSTER,
    '--disposable-id',
    UUID,
    '--target-db',
    TARGET,
    '--confirm-target',
    `${socket}:55432/${TARGET}`,
    '--out-dir',
    out,
    '--artifact',
    artifact,
    '--manifest',
    manifest,
    '--identity-file',
    identity,
  ];
  return { dir, bin, socket, log, out, artifact, manifest, identity, info, env, args };
}
function restore(
  s = restoreSetup(),
  cmd = 'run',
  extra: string[] = [],
  env: Record<string, string> = {},
) {
  // An external digest is mandatory (E-1): supply the original artifact's digest unless the test does.
  const digest = extra.includes('--expected-sha256') ? [] : ['--expected-sha256', s.info.sha256];
  const r = spawnSync(
    'bash',
    [
      RESTORE,
      cmd,
      ...s.args,
      ...(cmd === 'run' ? ['--yes-create-database'] : []),
      ...digest,
      ...extra,
    ],
    { env: { ...s.env, ...env }, encoding: 'utf8', timeout: 20000 },
  );
  const output = `${r.stdout}${r.stderr}`;
  for (const secret of [
    ADMIN_SECRET,
    OWNER_SECRET,
    KEY_CANARY,
    PRIVATE,
    'SYNTHETIC_DECRYPTED_PAYLOAD',
  ])
    assert.ok(!output.includes(secret), 'sensitive output');
  return { code: r.status, output };
}
test('F1/F2: plan remains offline; restricted direct authentication and approved owner SQL', () => {
  const s = restoreSetup();
  const p = restore(s, 'plan');
  assert.equal(p.code, 0, p.output);
  assert.equal(read(s.log), '');
  assert.ok(!existsSync(s.out));
  const r = restore(s);
  assert.equal(r.code, 0, r.output);
  const calls = read(s.log);
  assert.match(calls, /archive\[nook_migrator\]/);
  assert.ok(!calls.includes('--role='));
  for (const line of calls.split('\n').filter((l) => l.includes(' -f ')))
    assert.ok(line.startsWith(`psql[nook_migrator@${TARGET}]`));
  assert.ok(calls.includes('-h ' + s.socket));
  assert.deepEqual(readdirSync(s.out).sort(), ['receipt.json', 'report.txt']);
  for (const f of readdirSync(s.out)) {
    assert.equal(statSync(join(s.out, f)).mode & 0o777, 0o600);
    for (const v of [PRIVATE, ADMIN_SECRET, OWNER_SECRET, KEY_CANARY])
      assert.ok(!read(join(s.out, f)).includes(v));
  }
});
test('F1: ambient libpq redirects and unrelated credentials cannot reach database or age children', () => {
  const s = restoreSetup();
  const r = restore(s, 'run', [], {
    PGHOSTADDR: '203.0.113.99',
    PGHOST: 'prod.invalid',
    PGPORT: '5432',
    PGDATABASE: 'nook',
    PGUSER: 'postgres',
    PGPASSWORD: 'unrelated-unit-secret',
    PGSERVICE: 'production',
    PGSERVICEFILE: '/nonexistent',
    PGSYSCONFDIR: '/nonexistent',
    PGPASSFILE: '/nonexistent',
    PGOPTIONS: '-c role=postgres',
    PGSSLKEY: '/nonexistent',
    PGSSLCERT: '/nonexistent',
    UNRELATED_TOKEN: 'unit-only',
  });
  assert.equal(r.code, 0, r.output);
  assert.ok(!read(s.log).includes('UNSAFE_ENV'));
  const b = backupSetup();
  assert.equal(
    backup(b, { PGHOSTADDR: '203.0.113.99', PGSERVICE: 'production', UNRELATED_TOKEN: 'unit-only' })
      .code,
    0,
  );
});
test('F1: production-like URLs and remote override fail without database calls', () => {
  for (const hostname of [
    'postgres-17.railway.internal',
    'prod.internal',
    'localhost',
    '127.0.0.1',
  ]) {
    const s = restoreSetup();
    const r = restore(s, 'run', [], {
      DRILL_ADMIN_URL: `postgresql://synthetic_admin:${ADMIN_SECRET}@${hostname}:5432/postgres`,
    });
    assert.equal(r.code, 2);
    assert.equal(read(s.log), '');
  }
  const s = restoreSetup();
  assert.equal(restore(s, 'run', ['--allow-nonlocal-host']).code, 2);
  assert.equal(read(s.log), '');
});
test('F1/F2: UUID, system identity, endpoint, confirmation and elevated owner mismatches fail closed', () => {
  for (const c of [
    { uuid: 'aaaaaaaa-1234-4321-abcd-123456789abc' },
    { cluster: '7450000000000000002' },
    { elevated: true },
  ]) {
    const s = restoreSetup(c);
    assert.equal(restore(s).code, 2);
    assert.ok(!read(s.log).includes('CREATE DATABASE'));
    assert.ok(!read(s.log).includes('archive['));
  }
  const s = restoreSetup();
  assert.equal(restore(s, 'run', ['--confirm-target', 'wrong']).code, 2);
  assert.equal(read(s.log), '');
  const role = restoreSetup();
  const adminUrl = role.env.DRILL_ADMIN_URL;
  assert.ok(adminUrl);
  assert.equal(restore(role, 'run', [], { DRILL_RESTORE_URL: adminUrl }).code, 2);
  assert.equal(read(role.log), '');
});
test('F1: cleanup requires matching external receipt, cluster and database identity', () => {
  const s = restoreSetup();
  assert.equal(restore(s).code, 0);
  assert.equal(restore(s, 'cleanup').code, 0);
  assert.match(read(s.log), /DROP DATABASE/);
  const wrong = restoreSetup();
  assert.equal(restore(wrong).code, 0);
  assert.equal(
    restore(wrong, 'cleanup', [
      '--target-db',
      'nook_restore_drill_other',
      '--confirm-target',
      `${wrong.socket}:55432/nook_restore_drill_other`,
    ]).code,
    2,
  );
  assert.ok(!read(wrong.log).includes('DROP DATABASE'));
  const marker = restoreSetup({ cleanupMismatch: true });
  assert.equal(restore(marker).code, 0);
  assert.equal(restore(marker, 'cleanup').code, 2);
  assert.ok(!read(marker.log).includes('DROP DATABASE'));
  const absent = restoreSetup();
  assert.equal(restore(absent, 'cleanup').code, 2);
  assert.equal(read(absent.log), '');
  const prod = restoreSetup();
  assert.equal(restore(prod, 'cleanup', ['--target-db', 'nook']).code, 2);
  assert.equal(read(prod.log), '');
});
test('F1: cleanup rejects altered receipt OID and cluster identity without dropping anything', () => {
  const oid = restoreSetup();
  assert.equal(restore(oid).code, 0);
  const receiptPath = join(oid.out, 'receipt.json');
  const receipt = JSON.parse(read(receiptPath));
  receipt.oid = '43';
  writeFileSync(receiptPath, JSON.stringify(receipt));
  assert.equal(restore(oid, 'cleanup').code, 2);
  assert.ok(!read(oid.log).includes('DROP DATABASE'));
  const cluster = restoreSetup();
  assert.equal(restore(cluster).code, 0);
  assert.equal(restore(cluster, 'cleanup', ['--cluster-id', '7450000000000000002']).code, 2);
  assert.ok(!read(cluster.log).includes('DROP DATABASE'));
});

test('F3: malformed URL errors never expose supplied passwords or tracebacks', () => {
  for (const url of [
    `postgresql://synthetic_admin:${ADMIN_SECRET}@localhost：5432/postgres`,
    `postgresql://synthetic_admin:${ADMIN_SECRET}@[invalid/postgres`,
    `postgresql://synthetic_admin:${ADMIN_SECRET}@localhost:bad/postgres`,
    'not-a-url',
  ]) {
    const s = restoreSetup();
    const r = restore(s, 'run', [], { DRILL_ADMIN_URL: url });
    assert.equal(r.code, 2);
    assert.match(r.output, /invalid isolated connection configuration/);
    assert.ok(!r.output.includes('Traceback'));
    assert.equal(read(s.log), '');
  }
});
test('F4: sensitive pg_restore and age error values reach neither output nor diagnostic files', () => {
  for (const c of [{ restoreFail: true }, { ageFail: true }]) {
    const s = restoreSetup(c);
    const r = restore(s);
    assert.equal(r.code, 2);
    assert.deepEqual(readdirSync(s.out).sort(), ['receipt.json', 'report.txt']);
    for (const f of readdirSync(s.out)) assert.ok(!read(join(s.out, f)).includes(PRIVATE));
    assert.ok(!read(s.log).includes(' -f '));
  }
});
test('F6: strict JSON schema rejects malformed, duplicate, missing, mistyped and invalid manifest values offline', () => {
  const cases: ((info: ReturnType<typeof restoreSetup>['info']) => string)[] = [
    () => '{broken',
    (i) => JSON.stringify(i).replace('"migrations":2', '"migrations":2,"migrations":2'),
    (i) =>
      JSON.stringify(Object.fromEntries(Object.entries(i).filter(([k]) => k !== 'migrations'))),
    ...['bytes', 'migrations', 'sha256', 'server_version', 'taken_at', 'object'].map(
      (key) => (i: ReturnType<typeof restoreSetup>['info']) =>
        JSON.stringify({ ...i, [key]: null }),
    ),
    ...[0, -1, 1.5, true, '2', 2 ** 32].map(
      (value) => (i: ReturnType<typeof restoreSetup>['info']) =>
        JSON.stringify({ ...i, migrations: value }),
    ),
    ...[0, -1, 1.5, true, '20', 999999].map(
      (value) => (i: ReturnType<typeof restoreSetup>['info']) =>
        JSON.stringify({ ...i, bytes: value }),
    ),
    (i) => JSON.stringify({ ...i, sha256: 'xyz' }),
    (i) => JSON.stringify({ ...i, sha256: '0'.repeat(64) }),
    (i) => JSON.stringify({ ...i, taken_at: '20261340T020000Z' }),
    (i) => JSON.stringify({ ...i, object: '../' + basename(i.object) }),
    (i) => JSON.stringify({ ...i, extra: 1 }),
    (i) => JSON.stringify({ ...i, server_version: '18' }),
  ];
  for (const build of cases) {
    const s = restoreSetup();
    writeFileSync(s.manifest, build(s.info));
    assert.equal(restore(s, 'plan').code, 2);
    assert.equal(read(s.log), '');
    assert.ok(!existsSync(s.out));
  }
  const s = restoreSetup();
  assert.equal(restore(s, 'plan', ['--manifest', join(s.dir, 'missing')]).code, 2);
  assert.equal(read(s.log), '');
});
test('F6: trusted hash is supplementary and restored migration count is always checked', () => {
  const s = restoreSetup();
  assert.equal(restore(s, 'plan', ['--expected-sha256', '0'.repeat(64)]).code, 2);
  assert.equal(read(s.log), '');
  const bad = restoreSetup({ restoreLedger: '1|0' });
  assert.match(restore(bad).output, /restored migration count mismatch/);
  assert.ok(!read(join(bad.out, 'report.txt')).includes('PASS'));
});
test('existing controls: private keys, target names, output reuse and privilege violations remain guarded', () => {
  const loose = restoreSetup();
  chmodSync(loose.identity, 0o644);
  assert.equal(restore(loose, 'plan').code, 2);
  assert.equal(read(loose.log), '');
  for (const target of [
    'nook',
    'postgres',
    'nook_restore_drill_a;bad',
    `nook_restore_drill_${'a'.repeat(41)}`,
  ]) {
    const s = restoreSetup();
    assert.equal(restore(s, 'plan', ['--target-db', target]).code, 2);
    assert.equal(read(s.log), '');
  }
  const exists = restoreSetup();
  mkdirSync(exists.out);
  assert.equal(restore(exists).code, 2);
  assert.equal(read(exists.log), '');
  const drift = restoreSetup({ verify: 'table residents: nook_app UNEXPECTED DELETE' });
  assert.equal(restore(drift).code, 2);
  assert.ok(!read(join(drift.out, 'report.txt')).includes('PASS'));
});
test('image includes the approved verifier; architecture remains Railway-only and disabled', () => {
  const docker = read(join(KIT, 'backup/Dockerfile'));
  assert.match(docker, /FROM postgres:17\.11/);
  assert.match(docker, /COPY verify_privileges.sql \/usr\/local\/verify_privileges.sql/);
  assert.match(docker, /COPY backup\/backup.sh/);
  for (const file of [BACKUP, RESTORE, join(KIT, 'backup/Dockerfile')])
    assert.ok(!/awscli|s3api|AWS_ACCESS_KEY|S3_BUCKET|put-object/.test(read(file)));
  const doc = read(join(ROOT, 'docs/ops/BACKUP_RESTORE.md'));
  assert.match(doc, /Railway-native/);
  assert.match(doc, /NOT VERIFIED/);
  assert.match(doc, /BACKUP_STORAGE_APPROVAL/);
});
