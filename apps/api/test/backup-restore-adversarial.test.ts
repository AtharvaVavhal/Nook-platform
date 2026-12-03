import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';

// ADVERSARIAL UNIT TESTS for audit findings AUD-01..AUD-04. psql, pg_dump, pg_restore and age are
// stand-ins: nothing contacts a database or performs real age encryption. Every file, hash, race,
// symlink and crash below is real, synthetic and confined to freshly created temporary directories.
const ROOT = new URL('../../../', import.meta.url).pathname.replace(/\/$/, '');
const BACKUP = join(ROOT, 'docs/production/deploy-kit/backup/backup.sh');
const RESTORE = join(ROOT, 'scripts/ops/restore-age-artifact.sh');
const PYTHON = '/usr/bin/python3';
const WORK = realpathSync(mkdtempSync(join(tmpdir(), 'backup-adversarial-')));
const UUID = '13572468-1234-4321-abcd-123456789abc';
const CLUSTER = '7450000000000000001';
const STARTED = '2026-12-01 00:00:00+00';
const TARGET = 'nook_restore_drill_unit';
const STAMP = '20261203T020000Z';
const CIPHERTEXT = 'SYNTHETIC_CIPHERTEXT';
const OTHER_TEXT = 'ATTACKER_CIPHERTEXT!'; // same length as CIPHERTEXT on purpose
const ADMIN_PASSWORD = 'SYNTHETIC_ADMIN_PASSWORD';
const OWNER_PASSWORD = 'SYNTHETIC_OWNER_PASSWORD';
const q = (s: string) => `'${s.replaceAll("'", "'\\''")}'`;
const read = (p: string) => (existsSync(p) ? readFileSync(p, 'utf8') : '');
const sha = (s: string | Buffer) => createHash('sha256').update(s).digest('hex');
const fresh = () => mkdtempSync(join(WORK, 'case-'));
const shim = (bin: string, name: string, body: string) =>
  writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o700 });
assert.equal(CIPHERTEXT.length, OTHER_TEXT.length);

// ---------------------------------------------------------------------------------------------
// Restore harness
// ---------------------------------------------------------------------------------------------
interface Paths {
  dir: string;
  parent: string;
  out: string;
  artifact: string;
  victim: string;
  attacker: string;
  tmp: string;
}
interface RestoreConfig {
  /** Shell run once from the psql stand-in: at its first call, or at the first call after receipt.json exists. */
  hook?: (p: Paths) => string;
  hookWhen?: 'start' | 'after-receipt';
  /** Shell run inside the age stand-in before it consumes stdin. */
  ageHook?: (p: Paths) => string;
  /** Python prelude injected ahead of the helper when the named helper subcommand runs. */
  py?: { cmd: string; code: (p: Paths) => string };
}
const swapFile = (path: string, text: string) =>
  `printf %s ${q(text)} > ${q(path + '.new')} && mv -f ${q(path + '.new')} ${q(path)}`;
function restoreSetup(c: RestoreConfig = {}) {
  const dir = fresh();
  const p: Paths = {
    dir,
    parent: join(dir, 'parent'),
    out: join(dir, 'parent', 'report'),
    artifact: join(dir, `nook-${STAMP}.dump.age`),
    victim: join(dir, 'victim.txt'),
    attacker: join(dir, 'attacker'),
    tmp: join(dir, 'tmp'),
  };
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const socket = join(dir, `nook-disposable-${UUID}`);
  mkdirSync(socket, { mode: 0o700 });
  for (const d of [p.tmp, p.parent, p.attacker]) mkdirSync(d, { mode: 0o700 });
  const log = join(dir, 'calls');
  const manifest = `${p.artifact}.manifest.json`;
  const identity = join(dir, 'identity.txt');
  writeFileSync(p.artifact, CIPHERTEXT);
  writeFileSync(identity, 'SYNTHETIC_IDENTITY_CONTENT', { mode: 0o600 });
  writeFileSync(p.victim, 'VICTIM_ORIGINAL');
  const info = {
    object: `daily/${basename(p.artifact)}`,
    bytes: CIPHERTEXT.length,
    sha256: sha(CIPHERTEXT),
    server_version: '17',
    migrations: 2,
    taken_at: STAMP,
  };
  writeFileSync(manifest, JSON.stringify(info));
  const done = join(dir, 'hook.done');
  const condition =
    c.hookWhen === 'after-receipt' ? `[ -e ${q(join(p.out, 'receipt.json'))} ]` : 'true';
  shim(
    bin,
    'psql',
    `echo "psql[$PGUSER@$PGDATABASE] pw=$(printf %s "$PGPASSWORD" | /usr/bin/shasum -a 256 | /usr/bin/cut -d' ' -f1) $*" >> ${q(log)}
${c.hook ? `if [ ! -e ${q(done)} ] && ${condition}; then : > ${q(done)}; ${c.hook(p)}; fi` : ''}
case "$*" in
 *'FROM pg_control_system()'*) echo '${UUID}|${CLUSTER}|${STARTED}|t|synthetic_admin|postgres';;
 *'pg_postmaster_start_time()'*) echo "${UUID}|${STARTED}|t|nook_migrator|$PGDATABASE|f";;
 *'SHOW server_version_num'*) echo '170011';;
 *'count(*) FROM pg_database'*) echo 0;;
 *'SELECT oid::text FROM pg_database'*) echo 42;;
 *'SELECT oid::text,shobj_description'*) ${PYTHON} -c 'import json,sys; d=json.load(open(sys.argv[1])); print("42|nook-disposable:"+d["uuid"]+":"+d["cluster"]+":"+d["run"]+"|nook_migrator")' ${q(join(p.out, 'receipt.json'))};;
 *'-f '*) ;;
 *'_prisma_migrations'*) echo '2|0';;
 *) ;;
esac`,
  );
  shim(
    bin,
    'pg_restore',
    `[ "$1" != --version ] || { echo 'pg_restore (PostgreSQL) 17.11'; exit 0; }
echo "archive[$PGUSER] pw=$(printf %s "$PGPASSWORD" | /usr/bin/shasum -a 256 | /usr/bin/cut -d' ' -f1)" >> ${q(log)}
cat > ${q(join(dir, 'received'))}`,
  );
  shim(
    bin,
    'age',
    `[ -z "\${PGPASSWORD+x}" ] && [ -z "\${DRILL_ADMIN_URL+x}" ] && [ -z "\${DRILL_RESTORE_URL+x}" ] || exit 94
left="$(ls -A ${q(p.tmp)} | wc -l | tr -d ' ')"
keyarg=''; while [ $# -gt 0 ]; do [ "$1" != -i ] || keyarg="$2"; shift; done
keysum="$(cat "$keyarg" 2>/dev/null | /usr/bin/shasum -a 256 | /usr/bin/cut -d' ' -f1)"
echo "age key_arg=$keyarg key_sha=$keysum" >> ${q(log)}
echo "age fds=$(ls /dev/fd 2>/dev/null | tr '\n' ' ')" >> ${q(log)}
${c.ageHook ? c.ageHook(p) : ''}
sum="$(/usr/bin/shasum -a 256 | /usr/bin/cut -d' ' -f1)"
echo "age consumed=$sum snapshot_names_visible=$left" >> ${q(log)}
printf SYNTHETIC_DECRYPTED_PAYLOAD`,
  );
  if (c.py) {
    writeFileSync(join(dir, 'prelude.py'), c.py.code(p));
    shim(
      bin,
      'python3',
      `[ "$1" = -I ] && [ "$2" = -c ] || exec ${PYTHON} "$@"
src="$3"; shift 3
case "$1" in
 ${c.py.cmd}) exec ${PYTHON} -I -c "$(cat ${q(join(dir, 'prelude.py'))})
$src" "$@";;
esac
exec ${PYTHON} -I -c "$src" "$@"`,
    );
  }
  const url = (user: string, password: string) =>
    `postgresql://${user}:${password}@/postgres?host=${encodeURIComponent(socket)}&port=55432`;
  const env: Record<string, string> = {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: dir,
    NOOK_RESTORE_TMPDIR: p.tmp,
    DRILL_ADMIN_URL: url('synthetic_admin', ADMIN_PASSWORD),
    DRILL_RESTORE_URL: url('nook_migrator', OWNER_PASSWORD),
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
    p.out,
    '--artifact',
    p.artifact,
    '--manifest',
    manifest,
    '--identity-file',
    identity,
  ];
  return { ...p, bin, socket, log, manifest, identity, info, env, args, url };
}
type Restore = ReturnType<typeof restoreSetup>;
const SENSITIVE = [
  ADMIN_PASSWORD,
  OWNER_PASSWORD,
  'SYNTHETIC_IDENTITY_CONTENT',
  'SYNTHETIC_DECRYPTED_PAYLOAD',
];
/**
 * Restore now REQUIRES an external digest (E-1). Tests pass the original artifact's digest by default,
 * exactly as an operator would supply it from a separate channel; `digest: null` omits the option.
 */
function restore(
  s: Restore,
  cmd = 'run',
  extra: string[] = [],
  env: Record<string, string> = {},
  args = s.args,
  digest: string | null = sha(CIPHERTEXT),
) {
  const own = extra.includes('--expected-sha256') || digest === null;
  const r = spawnSync(
    'bash',
    [
      RESTORE,
      cmd,
      ...args,
      ...(cmd === 'run' ? ['--yes-create-database'] : []),
      ...(own ? [] : ['--expected-sha256', digest]),
      ...extra,
    ],
    { env: { ...s.env, ...env }, encoding: 'utf8', timeout: 30000 },
  );
  const output = `${r.stdout}${r.stderr}`;
  for (const secret of SENSITIVE) assert.ok(!output.includes(secret), 'sensitive output');
  assert.ok(!output.includes('Traceback'));
  return { code: r.status, output };
}
const withOut = (s: Restore, out: string) => s.args.map((a) => (a === s.out ? out : a));
const consumed = (s: Restore) =>
  read(s.log)
    .split('\n')
    .filter((l) => l.startsWith('age consumed='))
    .map((l) => /consumed=([0-9a-f]{64})/.exec(l)?.[1]);
const reportOf = (s: Restore) => read(join(s.out, 'report.txt'));
function assertNoWrongConsumption(s: Restore) {
  for (const c of consumed(s))
    assert.equal(c, sha(CIPHERTEXT), 'age consumed bytes that were not the verified artifact');
}
const calls = (s: Restore) => read(s.log);

test('control: an untouched artifact is consumed once, byte-identical, from an unnamed snapshot', () => {
  const s = restoreSetup();
  const r = restore(s);
  assert.equal(r.code, 0, r.output);
  assert.deepEqual(consumed(s), [sha(CIPHERTEXT)]);
  assert.match(calls(s), /snapshot_names_visible=0/);
  assert.deepEqual(readdirSync(s.tmp), []);
  assert.match(reportOf(s), /^PASS/);
});

// ---- AUD-01 ---------------------------------------------------------------------------------------
test('AUD-01: artifact replaced after hash validation never reaches age', () => {
  const s = restoreSetup({ hook: (p) => swapFile(p.artifact, OTHER_TEXT) });
  const r = restore(s);
  assert.equal(r.code, 2, r.output);
  assert.deepEqual(consumed(s), []);
  assert.equal(read(join(s.dir, 'received')), '');
  assert.ok(!reportOf(s).includes('PASS'));
});
test('AUD-01: symlink substituted after validation is refused even when its target is byte-identical', () => {
  const s = restoreSetup({
    hook: (p) =>
      `cp ${q(p.artifact)} ${q(p.victim)} && ln -s ${q(p.victim)} ${q(p.artifact + '.new')} && mv -f ${q(p.artifact + '.new')} ${q(p.artifact)}`,
  });
  const r = restore(s);
  assert.equal(r.code, 2, r.output);
  assert.deepEqual(consumed(s), []);
  assert.ok(lstatSync(s.artifact).isSymbolicLink());
  assert.ok(!reportOf(s).includes('PASS'));
});
test('AUD-01: symlink, FIFO, oversized and undersized artifacts fail offline validation', () => {
  const link = restoreSetup();
  const real = `${link.artifact}.real`;
  writeFileSync(real, CIPHERTEXT);
  spawnSync('mv', ['-f', real, link.victim]);
  spawnSync('rm', [link.artifact]);
  symlinkSync(link.victim, link.artifact);
  assert.equal(restore(link, 'plan').code, 2);
  const fifo = restoreSetup();
  spawnSync('rm', [fifo.artifact]);
  assert.equal(spawnSync('mkfifo', [fifo.artifact]).status, 0);
  assert.equal(restore(fifo, 'plan').code, 2);
  for (const text of [CIPHERTEXT + 'X', CIPHERTEXT.slice(1)]) {
    const s = restoreSetup();
    writeFileSync(s.artifact, text);
    assert.equal(restore(s, 'plan').code, 2);
    assert.equal(calls(s), '');
  }
});
test('AUD-01: artifact replaced during decryption preparation (between hash check and age start)', () => {
  const s = restoreSetup({
    py: {
      cmd: 'decrypt',
      code: (p) => `import os,subprocess
_Popen=subprocess.Popen
def Popen(*a,**k):
    open(${JSON.stringify(p.artifact + '.new')},'w').write(${JSON.stringify(OTHER_TEXT)})
    os.replace(${JSON.stringify(p.artifact + '.new')},${JSON.stringify(p.artifact)})
    return _Popen(*a,**k)
subprocess.Popen=Popen`,
    },
  });
  const r = restore(s);
  assert.equal(r.code, 2, r.output);
  assertNoWrongConsumption(s);
  assert.equal(read(s.artifact), OTHER_TEXT);
  assert.ok(!reportOf(s).includes('PASS'));
});
test('AUD-01: concurrent modification while the artifact is being copied fails closed', () => {
  const s = restoreSetup({
    py: {
      cmd: 'decrypt',
      code: (p) => `import os
_read=os.read
state={'n':0}
def read(fd,n):
    b=_read(fd,n)
    if b and state['n']==0:
        state['n']=1
        with open(${JSON.stringify(p.artifact)},'ab') as f: f.write(b'X')
    return b
os.read=read`,
    },
  });
  const r = restore(s);
  assert.equal(r.code, 2, r.output);
  assert.deepEqual(consumed(s), []);
  assert.ok(!reportOf(s).includes('PASS'));
  // Same-size in-place overwrite: never accepted as a different artifact (age sees only verified bytes).
  const inPlace = restoreSetup({
    py: {
      cmd: 'decrypt',
      code: (p) => `import os
_read=os.read
state={'n':0}
def read(fd,n):
    b=_read(fd,n)
    if b and state['n']==0:
        state['n']=1
        with open(${JSON.stringify(p.artifact)},'r+b') as f: f.write(b'Z')
    return b
os.read=read`,
    },
  });
  restore(inPlace);
  assertNoWrongConsumption(inPlace);
});
test('AUD-01: the snapshot is isolated from later changes to the source path', () => {
  const inPlace = restoreSetup({ ageHook: (p) => `printf TAMPER >> ${q(p.artifact)}` });
  const a = restore(inPlace);
  assert.equal(a.code, 0, a.output);
  assert.deepEqual(consumed(inPlace), [sha(CIPHERTEXT)]); // appended bytes never reached age
  const swap = restoreSetup({ ageHook: (p) => swapFile(p.artifact, OTHER_TEXT) });
  const b = restore(swap);
  assert.equal(b.code, 2, b.output); // pathname identity changed while age ran: fail closed
  assertNoWrongConsumption(swap);
  assert.ok(!reportOf(swap).includes('PASS'));
});
test('AUD-01: the trusted digest fixed before database work binds the consumed bytes', () => {
  const s = restoreSetup({
    hook: (p) =>
      `${swapFile(p.artifact, OTHER_TEXT)}; ${swapFile(p.artifact + '.manifest.json', JSON.stringify({ ...JSON.parse(readFileSync(p.artifact + '.manifest.json', 'utf8')), sha256: sha(OTHER_TEXT) }))}`,
  });
  const r = restore(s, 'run', ['--expected-sha256', sha(CIPHERTEXT)]);
  assert.equal(r.code, 2, r.output); // a consistent replacement artifact+manifest is still not the validated one
  assert.deepEqual(consumed(s), []);
});
test('AUD-01: the snapshot directory must be private and free of symlinks', () => {
  const open = restoreSetup();
  chmodSync(open.tmp, 0o777);
  assert.equal(restore(open, 'plan').code, 2);
  const link = restoreSetup();
  const alias = join(link.dir, 'tmp-alias');
  symlinkSync(link.tmp, alias);
  assert.equal(restore(link, 'plan', [], { NOOK_RESTORE_TMPDIR: alias }).code, 2);
  assert.equal(calls(link), '');
});

// ---- AUD-02 ---------------------------------------------------------------------------------------
test('AUD-02: output directory replaced by a symlink after creation never receives files', () => {
  for (const when of ['start', 'after-receipt'] as const) {
    const s = restoreSetup({
      hookWhen: when,
      hook: (p) => `mv ${q(p.out)} ${q(p.out + '.old')} && ln -s ${q(p.attacker)} ${q(p.out)}`,
    });
    const r = restore(s);
    assert.equal(r.code, 2, r.output);
    assert.deepEqual(readdirSync(s.attacker), []);
    assert.ok(
      !existsSync(join(s.out + '.old', 'report.txt')) ||
        !read(join(s.out + '.old', 'report.txt')).includes('PASS'),
    );
  }
});
test('AUD-02: output directory replaced by a different real directory is a safe failure', () => {
  for (const when of ['start', 'after-receipt'] as const) {
    const s = restoreSetup({
      hookWhen: when,
      hook: (p) => `mv ${q(p.out)} ${q(p.out + '.old')} && mkdir -m 700 ${q(p.out)}`,
    });
    const r = restore(s);
    assert.equal(r.code, 2, r.output);
    assert.deepEqual(readdirSync(s.out), []);
    assert.ok(
      !existsSync(join(s.out + '.old', 'report.txt')) ||
        !read(join(s.out + '.old', 'report.txt')).includes('PASS'),
    );
  }
});
test('AUD-02: report.txt / receipt.json symlinks are never followed and never overwrite', () => {
  const report = restoreSetup({
    hookWhen: 'after-receipt',
    hook: (p) => `ln -s ${q(p.victim)} ${q(join(p.out, 'report.txt'))}`,
  });
  assert.equal(restore(report).code, 2);
  assert.equal(read(report.victim), 'VICTIM_ORIGINAL');
  assert.ok(lstatSync(join(report.out, 'report.txt')).isSymbolicLink());
  const receipt = restoreSetup({
    hookWhen: 'start',
    hook: (p) => `ln -s ${q(p.victim)} ${q(join(p.out, 'receipt.json'))}`,
  });
  assert.equal(restore(receipt).code, 2);
  assert.equal(read(receipt.victim), 'VICTIM_ORIGINAL');
  assert.ok(!calls(receipt).includes('CREATE DATABASE') || !calls(receipt).includes('archive['));
  const existing = restoreSetup({
    hookWhen: 'after-receipt',
    hook: (p) => `printf KEEP > ${q(join(p.out, 'report.txt'))}`,
  });
  assert.equal(restore(existing).code, 2);
  assert.equal(read(join(existing.out, 'report.txt')), 'KEEP');
});
test('AUD-02: traversal, relative, trailing-slash and empty-component output paths are refused offline', () => {
  const s = restoreSetup();
  const escape = join(s.parent, 'escaped');
  for (const out of [
    `${s.parent}/x/../escaped`,
    `${s.parent}/../parent/escaped`,
    'relative-report',
    './report',
    `${s.parent}/escaped/`,
    `${s.parent}//escaped`,
    `${s.parent}/./escaped`,
    '/',
    `${s.parent}/${'a'.repeat(300)}`,
  ]) {
    for (const cmd of ['plan', 'run']) {
      assert.equal(restore(s, cmd, [], {}, withOut(s, out)).code, 2, `${cmd} ${out}`);
    }
  }
  assert.equal(calls(s), '');
  assert.deepEqual(readdirSync(s.parent), []);
  assert.ok(!existsSync(escape));
});
test('AUD-02: pre-existing file, directory, symlink and dangling symlink at the output path are refused', () => {
  for (const make of [
    (s: Restore) => writeFileSync(s.out, 'EXISTING'),
    (s: Restore) => mkdirSync(s.out),
    (s: Restore) => symlinkSync(s.attacker, s.out),
    (s: Restore) => symlinkSync(join(s.dir, 'nowhere'), s.out),
  ]) {
    const s = restoreSetup();
    make(s);
    assert.equal(restore(s, 'plan').code, 2);
    assert.equal(restore(s).code, 2);
    assert.equal(calls(s), '');
    assert.deepEqual(readdirSync(s.attacker), []);
  }
});
test('AUD-02: unsafe ancestors (symlinked, group/world-writable) are refused before any directory is created', () => {
  const link = restoreSetup();
  const alias = join(link.dir, 'parent-alias');
  symlinkSync(link.parent, alias);
  assert.equal(restore(link, 'run', [], {}, withOut(link, join(alias, 'report'))).code, 2);
  assert.deepEqual(readdirSync(link.parent), []);
  for (const mode of [0o777, 0o770, 0o722]) {
    const s = restoreSetup();
    chmodSync(s.parent, mode);
    assert.equal(restore(s).code, 2, mode.toString(8));
    assert.deepEqual(readdirSync(s.parent), []);
    assert.equal(calls(s), '');
  }
});
test('AUD-02: tools never write into the report directory and files stay 0600 in a 0700 directory', () => {
  const s = restoreSetup();
  assert.equal(restore(s).code, 0);
  assert.deepEqual(readdirSync(s.out).sort(), ['receipt.json', 'report.txt']);
  assert.equal(statSync(s.out).mode & 0o777, 0o700);
  for (const f of readdirSync(s.out)) assert.equal(statSync(join(s.out, f)).mode & 0o777, 0o600);
});
test('AUD-02: cleanup reads its receipt only through the verified directory and refuses substitutions', () => {
  const link = restoreSetup();
  assert.equal(restore(link).code, 0);
  const copy = join(link.dir, 'receipt.copy');
  writeFileSync(copy, read(join(link.out, 'receipt.json')), { mode: 0o600 });
  spawnSync('rm', [join(link.out, 'receipt.json')]);
  symlinkSync(copy, join(link.out, 'receipt.json'));
  assert.equal(restore(link, 'cleanup').code, 2);
  assert.ok(!calls(link).includes('DROP DATABASE'));
  const dirLink = restoreSetup();
  assert.equal(restore(dirLink).code, 0);
  spawnSync('mv', [dirLink.out, join(dirLink.dir, 'real-out')]);
  symlinkSync(join(dirLink.dir, 'real-out'), dirLink.out);
  assert.equal(restore(dirLink, 'cleanup').code, 2);
  assert.ok(!calls(dirLink).includes('DROP DATABASE'));
  const loose = restoreSetup();
  assert.equal(restore(loose).code, 0);
  chmodSync(join(loose.out, 'receipt.json'), 0o644);
  assert.equal(restore(loose, 'cleanup').code, 2);
  const ok = restoreSetup();
  assert.equal(restore(ok).code, 0);
  assert.equal(restore(ok, 'cleanup').code, 0);
  assert.ok(calls(ok).includes('DROP DATABASE'));
});

// ---- AUD-04 ---------------------------------------------------------------------------------------
const REJECTED_PASSWORDS: [string, string][] = [
  ['encoded newline', 'abc%0Adef'],
  ['encoded newline (lowercase)', 'abc%0adef'],
  ['encoded carriage return', 'abc%0Ddef'],
  ['encoded CRLF', 'abc%0D%0Adef'],
  ['encoded tab', 'abc%09def'],
  ['raw tab', 'abc\tdef'],
  ['raw newline', 'abc\ndef'],
  ['raw carriage return', 'abc\rdef'],
  ['encoded NUL', 'abc%00def'],
  ['encoded DEL', 'abc%7Fdef'],
  ['encoded C1 NEL', 'abc%C2%85def'],
  ['encoded line separator', 'abc%E2%80%A8def'],
  ['encoded paragraph separator', 'abc%E2%80%A9def'],
  ['raw fullwidth colon', 'abc\uFF1Adef'],
  ['malformed percent (non-hex)', 'abc%zzdef'],
  ['malformed percent (one digit)', 'abc%4'],
  ['malformed percent (trailing)', 'abc%'],
  ['invalid UTF-8 sequence', 'abc%FFdef'],
  ['truncated UTF-8 sequence', 'abc%C3'],
  ['empty password', ''],
];
test('AUD-04: unsupported or malformed credentials fail with one sanitized error and no database contact', () => {
  for (const variable of ['DRILL_ADMIN_URL', 'DRILL_RESTORE_URL']) {
    const user = variable === 'DRILL_ADMIN_URL' ? 'synthetic_admin' : 'nook_migrator';
    for (const [label, password] of REJECTED_PASSWORDS) {
      const s = restoreSetup();
      const r = restore(s, 'run', [], { [variable]: s.url(user, password) });
      assert.equal(r.code, 2, `${variable} ${label}: ${r.output}`);
      assert.equal(r.output.trim(), 'STOP: invalid isolated connection configuration', label);
      assert.equal(calls(s), '', label);
      assert.ok(!existsSync(s.out), label);
      for (const fragment of ['abc', 'def', '%0', '%zz'])
        assert.ok(!r.output.includes(fragment), label);
    }
    const s = restoreSetup();
    const noPassword = `postgresql://${user}@/postgres?host=${encodeURIComponent(s.socket)}&port=55432`;
    const emptyPassword = `postgresql://${user}:@/postgres?host=${encodeURIComponent(s.socket)}&port=55432`;
    for (const value of [noPassword, emptyPassword]) {
      const r = restore(s, 'run', [], { [variable]: value });
      assert.equal(r.code, 2);
      assert.equal(r.output.trim(), 'STOP: invalid isolated connection configuration');
    }
  }
});
test('AUD-04: valid URL-encoded credentials are preserved byte-for-byte', () => {
  const cases: [string, string][] = [
    ['p%40ss%3Aw%2Ford%25%23%3F%5B%5D', 'p@ss:w/ord%#?[]'],
    ['sp%20ace%2Band%26eq%3D', 'sp ace+and&eq='],
    ["a!$&'()*+,;=b", "a!$&'()*+,;=b"],
    ['caf%C3%A9', 'café'],
    ['full%EF%BC%9Awidth', 'full\uFF1Awidth'],
    ['%5C%22%27%60%24%28%29', '\\"\'`$()'],
  ];
  for (const [encoded, decoded] of cases) {
    const s = restoreSetup();
    const r = restore(s, 'run', [], { DRILL_ADMIN_URL: s.url('synthetic_admin', encoded) });
    assert.equal(r.code, 0, `${encoded}: ${r.output}`);
    const admin = calls(s)
      .split('\n')
      .filter((l) => l.startsWith('psql[synthetic_admin@'));
    assert.ok(admin.length > 0);
    for (const line of admin)
      assert.ok(line.includes(`pw=${sha(decoded)}`), `${encoded} altered in transit`);
    assert.ok(!r.output.includes(decoded));
    for (const f of readdirSync(s.out)) assert.ok(!read(join(s.out, f)).includes(decoded));
  }
  const s = restoreSetup();
  const owner = restore(s, 'run', [], { DRILL_RESTORE_URL: s.url('nook_migrator', 'o%0Ak') });
  assert.equal(owner.code, 2);
});
test('AUD-04: no eval or line-oriented credential transfer remains in the restore script', () => {
  const script = read(RESTORE);
  assert.ok(!/\beval\b/.test(script.replace(/#.*$/gm, '')));
  assert.ok(!script.includes('shlex'));
  assert.match(script, /read -r -d ''/);
  assert.match(script, /printf -v/);
});

// ---------------------------------------------------------------------------------------------
// AUD-03: publication durability and crash behavior (backup.sh)
// ---------------------------------------------------------------------------------------------
type CrashPoint =
  | 'before-file-sync'
  | 'after-file-sync'
  | 'after-stage-sync'
  | 'during-rename'
  | 'after-rename';
interface BackupConfig {
  crash?: CrashPoint;
  /** Apply the instrumented crash/log only to a publication whose destination contains this text. */
  only?: string;
  slowMs?: number;
  tiers?: string;
}
function backupSetup(c: BackupConfig = {}) {
  const dir = fresh();
  const bin = join(dir, 'bin');
  const volume = join(dir, 'volume');
  mkdirSync(bin);
  mkdirSync(volume);
  const log = join(dir, 'calls');
  const events = join(dir, 'events');
  shim(
    bin,
    'psql',
    `case "$*" in
 *'-f '*) ;;
 *'SHOW server_version_num'*) echo 170011;;
 *to_regclass*) echo t;;
 *'SELECT migration_name'*) printf '%s\\n' 20261201_unit;;
 *'count(*) FILTER'*) echo '2|0';;
 *'SELECT EXISTS'*) echo f;;
 *) exit 97;;
esac`,
  );
  shim(
    bin,
    'pg_dump',
    `[ "$1" != --version ] || { echo 'pg_dump (PostgreSQL) 17.11'; exit 0; }\necho pg_dump >> ${q(log)}\nprintf SYNTHETIC_DUMP`,
  );
  shim(bin, 'age', `echo age >> ${q(log)}\ncat`);
  const prelude = [
    'import fcntl,os,signal,sys,time',
    `LOG=${JSON.stringify(events)};VOL=${JSON.stringify(volume)};CRASH=${JSON.stringify(c.crash ?? '')};ONLY=${JSON.stringify(c.only ?? '')};SLOW=${(c.slowMs ?? 0) / 1000}`,
    'sys.argv=sys.argv[1:]',
    'ACTIVE=(not ONLY) or ONLY in sys.argv[3]',
    'state={"renamed":False,"synced":False}',
    'def path_of(fd):',
    ' try:',
    "  if sys.platform=='darwin': return fcntl.fcntl(fd,50,b'\\0'*1024).split(b'\\0')[0].decode()",
    "  return os.readlink('/proc/self/fd/%d'%fd)",
    " except Exception: return '?'",
    'def kind(p):',
    ' b=os.path.basename(p)',
    " if b.endswith('.dump.age'): return 'artifact'",
    " if b.endswith('.manifest.json'): return 'manifest'",
    " if b.startswith('.pending.'): return 'stage'",
    " if p==VOL: return 'volume'",
    " if os.path.dirname(p)==VOL: return 'tier:'+b",
    " return 'other'",
    'def log(x): open(LOG,"a").write(x+"\\n")',
    'def die(why):',
    ' log("CRASH "+why)',
    ' os.kill(os.getppid(),signal.SIGKILL);os.kill(os.getpid(),signal.SIGKILL)',
    '_fsync=os.fsync;_rename=os.rename',
    'def fsync(fd):',
    ' k=kind(path_of(fd))',
    ' if ACTIVE:',
    '  if CRASH=="before-file-sync" and not state["synced"]: die(CRASH)',
    '  if CRASH=="after-file-sync" and k=="stage": die(CRASH)',
    '  if CRASH=="after-rename" and state["renamed"]: die(CRASH)',
    '  if SLOW: time.sleep(SLOW)',
    ' _fsync(fd)',
    ' state["synced"]=True',
    ' if ACTIVE: log("FSYNC "+k)',
    'def rename(a,b):',
    ' if ACTIVE:',
    '  if CRASH=="after-stage-sync": die(CRASH)',
    '  if SLOW: time.sleep(SLOW)',
    ' _rename(a,b);state["renamed"]=True',
    ' if ACTIVE:',
    '  log("RENAME")',
    '  if CRASH=="during-rename": die(CRASH)',
    'os.fsync=fsync;os.rename=rename',
    "exec(compile(sys.stdin.read(),'<publication>','exec'))",
  ].join('\n');
  writeFileSync(join(dir, 'prelude.py'), prelude);
  shim(
    bin,
    'python3',
    `[ "$2" != publish ] || exec ${PYTHON} -c "$(cat ${q(join(dir, 'prelude.py'))})" "$@"\nexec ${PYTHON} "$@"`,
  );
  shim(bin, 'date', `echo '${STAMP} ${c.tiers ?? '4 03'}'`);
  const env: Record<string, string> = {
    PATH: `${bin}:/usr/bin:/bin`,
    HOME: dir,
    BACKUP_TMPDIR: dir,
    BACKUP_DIR: volume,
    BACKUP_ALLOW_UNMOUNTED: '1',
    BACKUP_DB_HOST: '127.0.0.1',
    BACKUP_DB_NAME: 'synthetic',
    BACKUP_DB_USER: 'nook_backup',
    BACKUP_DB_PASSWORD: OWNER_PASSWORD,
    DB_CA_PEM: 'SYNTHETIC_PUBLIC_CA',
    AGE_RECIPIENTS: 'age1synthetic',
    BACKUP_EXPECTED_MIGRATIONS_SHA256: sha('20261201_unit\n'),
  };
  return { dir, bin, volume, log, events, env };
}
type Backup = ReturnType<typeof backupSetup>;
function runBackup(s: Backup, extra: Record<string, string> = {}) {
  const r = spawnSync('bash', [BACKUP], {
    env: { ...s.env, ...extra },
    encoding: 'utf8',
    timeout: 30000,
  });
  return { code: r.status, signal: r.signal, output: `${r.stdout}${r.stderr}` };
}
const eventNames = (s: Backup) =>
  read(s.events)
    .split('\n')
    .filter((l) => l && !l.startsWith('CRASH'));
/** Every recovery-point name that is visible must hold exactly one complete, self-consistent pair. */
function assertOnlyCompletePairsVisible(volume: string) {
  const visible: string[] = [];
  for (const tier of ['daily', 'weekly', 'monthly']) {
    const root = join(volume, tier);
    if (!existsSync(root)) continue;
    for (const name of readdirSync(root)) {
      if (!name.startsWith('nook-')) continue;
      visible.push(`${tier}/${name}`);
      const a = `${name}.dump.age`;
      assert.deepEqual(
        readdirSync(join(root, name)).sort(),
        [a, `${a}.manifest.json`].sort(),
        `${tier}/${name} incomplete`,
      );
      const manifest = JSON.parse(read(join(root, name, `${a}.manifest.json`)));
      const data = readFileSync(join(root, name, a));
      assert.equal(manifest.sha256, sha(data));
      assert.equal(manifest.bytes, data.length);
      assert.equal(manifest.object, `${tier}/${name}/${a}`);
    }
  }
  return visible;
}
const pendingLeft = (volume: string, tier = 'daily') =>
  existsSync(join(volume, tier))
    ? readdirSync(join(volume, tier)).filter((n) => n.startsWith('.pending.'))
    : [];

test('AUD-03: files, staging directory, rename and destination directories are synchronized in order', () => {
  const s = backupSetup();
  const r = runBackup(s);
  assert.equal(r.code, 0, r.output);
  assert.deepEqual(eventNames(s), [
    'FSYNC artifact',
    'FSYNC manifest',
    'FSYNC stage',
    'RENAME',
    'FSYNC tier:daily',
    'FSYNC volume',
  ]);
  assert.equal(assertOnlyCompletePairsVisible(s.volume).length, 1);
  assert.deepEqual(pendingLeft(s.volume), []);
});
test('AUD-03: every tier publishes with the same ordered, durable sequence', () => {
  const s = backupSetup({ tiers: '7 01' });
  assert.equal(runBackup(s).code, 0);
  const names = eventNames(s);
  assert.equal(names.filter((n) => n === 'RENAME').length, 3);
  for (let i = 0; i < names.length; i += 6)
    assert.deepEqual(
      names.slice(i, i + 6).map((n) => n.replace(/tier:\w+/, 'tier')),
      ['FSYNC artifact', 'FSYNC manifest', 'FSYNC stage', 'RENAME', 'FSYNC tier', 'FSYNC volume'],
    );
  assert.equal(assertOnlyCompletePairsVisible(s.volume).length, 3);
});
const CRASHES: { point: CrashPoint; visible: boolean; note: string }[] = [
  { point: 'before-file-sync', visible: false, note: 'nothing synchronized yet' },
  { point: 'after-file-sync', visible: false, note: 'contents durable, directory entries not yet' },
  { point: 'after-stage-sync', visible: false, note: 'complete durable pair, still unpublished' },
  {
    point: 'during-rename',
    visible: true,
    note: 'rename took effect; process died before returning',
  },
  {
    point: 'after-rename',
    visible: true,
    note: 'published; destination directory not yet synchronized',
  },
];
for (const { point, visible, note } of CRASHES) {
  test(`AUD-03: crash ${point} (${note}) never exposes an incomplete pair and fails closed`, () => {
    const s = backupSetup({ crash: point });
    const r = runBackup(s);
    assert.equal(r.signal, 'SIGKILL', `${r.code} ${r.output}`);
    assert.match(read(s.events), new RegExp(`CRASH ${point}`));
    const seen = assertOnlyCompletePairsVisible(s.volume);
    assert.equal(seen.length, visible ? 1 : 0, JSON.stringify(seen));
    assert.equal(pendingLeft(s.volume).length, visible ? 0 : 1);
    // No success was ever reported. The kernel released the dead writer's lock, so the next run proceeds, says the
    // previous one did not finish, and leaves its unfinished staging data alone.
    assert.ok(!r.output.includes('Backup published'));
    assert.match(read(join(s.volume, '.nook-backup.flock')), /^running /);
    const staged = pendingLeft(s.volume);
    const again = runBackup(s, {});
    assert.match(again.output, /previous backup run did not finish/);
    assert.deepEqual(
      pendingLeft(s.volume).filter((n) => staged.includes(n)),
      staged,
    );
    assertOnlyCompletePairsVisible(s.volume);
  });
}
test('AUD-03: a crash in a later tier leaves the earlier tier complete and the later tier invisible', () => {
  const s = backupSetup({ tiers: '7 01', crash: 'after-stage-sync', only: '/weekly/' });
  const r = runBackup(s);
  assert.equal(r.signal, 'SIGKILL');
  const seen = assertOnlyCompletePairsVisible(s.volume);
  assert.equal(seen.length, 1);
  assert.ok(seen[0]!.startsWith('daily/'));
  assert.equal(pendingLeft(s.volume, 'weekly').length, 1);
  assert.equal(pendingLeft(s.volume, 'monthly').length, 0);
});
test('AUD-03: observers polling during a slow publication only ever see complete pairs', async () => {
  const s = backupSetup({ slowMs: 120 });
  const child = spawn('bash', [BACKUP], { env: s.env, stdio: 'ignore' });
  const finished = new Promise<number | null>((resolve) => child.on('exit', resolve));
  let sawPartialStage = false;
  let sawFinal = false;
  let running = true;
  void finished.then(() => (running = false));
  while (running) {
    const tier = join(s.volume, 'daily');
    if (existsSync(tier)) {
      for (const name of readdirSync(tier)) {
        try {
          if (name.startsWith('.pending.')) {
            if (readdirSync(join(tier, name)).length < 2) sawPartialStage = true;
          } else if (name.startsWith('nook-')) {
            sawFinal = true;
            assertOnlyCompletePairsVisible(s.volume);
          }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; // renamed away under us
        }
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 3));
  }
  assert.equal(await finished, 0);
  assert.ok(sawPartialStage, 'test never observed the incomplete staging window');
  assert.ok(sawFinal);
  assertOnlyCompletePairsVisible(s.volume);
});
test('AUD-03: retention retires a recovery point atomically and clears interrupted retirements', () => {
  const s = backupSetup();
  for (const stamp of ['20270101T020000Z', '20270102T020000Z']) {
    const id = stamp.slice(6, 8).repeat(16);
    const name = `nook-${stamp}-${id}`;
    const dir = join(s.volume, 'daily', name);
    mkdirSync(dir, { recursive: true });
    const artifact = `${name}.dump.age`;
    writeFileSync(join(dir, artifact), 'OLD');
    writeFileSync(
      join(dir, `${artifact}.manifest.json`),
      JSON.stringify({
        object: `daily/${name}/${artifact}`,
        bytes: 3,
        sha256: sha('OLD'),
        server_version: '17',
        migrations: 2,
        taken_at: stamp,
      }),
    );
  }
  const leftover = join(s.volume, 'daily', '.retired.deadbeef');
  mkdirSync(leftover);
  writeFileSync(join(leftover, 'half-deleted'), 'x');
  const r = runBackup(s, { BACKUP_KEEP_DAILY: '2' });
  assert.equal(r.code, 0, r.output);
  assert.ok(!existsSync(leftover));
  assert.equal(assertOnlyCompletePairsVisible(s.volume).length, 2);
  assert.deepEqual(
    readdirSync(join(s.volume, 'daily')).filter((n) => n.startsWith('.')),
    [],
  );
});
test('AUD-03: the documented guarantees and publication order are present in the script', () => {
  const script = read(BACKUP);
  for (const token of [
    'F_FULLFSYNC',
    'os.O_DIRECTORY',
    'Atomic visibility',
    'crash durability',
    '.retired.',
  ])
    assert.ok(script.includes(token), token);
  const order = [
    'sync(artifact)',
    'sync(stage,os.O_DIRECTORY)',
    'os.rename(stage,dest)',
    'sync(dest.parent,os.O_DIRECTORY)',
  ].map((t) => script.indexOf(t));
  assert.ok(order.every((n) => n > 0) && [...order].sort((a, b) => a - b).join() === order.join());
});

// ---------------------------------------------------------------------------------------------
// Static contracts
// ---------------------------------------------------------------------------------------------
test('static: shell and embedded Python syntax are valid and no raw tool diagnostics are redirected into files', () => {
  for (const file of [BACKUP, RESTORE]) {
    const syntax = spawnSync('bash', ['-n', file], { encoding: 'utf8' });
    assert.equal(syntax.status, 0, syntax.stderr);
    const text = read(file);
    assert.ok(
      !/2>&1/.test(text.replace(/#.*$/gm, '').replaceAll('>/dev/null 2>&1', '')),
      `${file} merges stderr into a retained stream`,
    );
  }
  const text = read(RESTORE);
  const helper = /read -r -d '' PYHELPER <<'PY' \|\| true\n([\s\S]*?)\nPY\n/.exec(text)?.[1];
  assert.ok(helper);
  const compiled = spawnSync(PYTHON, ['-I', '-c', 'import ast,sys; ast.parse(sys.stdin.read())'], {
    input: helper,
    encoding: 'utf8',
  });
  assert.equal(compiled.status, 0, compiled.stderr);
  for (const forbidden of ['shell=True', 'os.system', 'pickle', 'eval('])
    assert.ok(!helper.includes(forbidden), forbidden);
});

// ---------------------------------------------------------------------------------------------
// Phase 7: E-1 (mandatory external digest) and E-2 (identity key handling)
// ---------------------------------------------------------------------------------------------
const never = (s: Restore, why: string) => {
  assert.ok(!/^age/m.test(calls(s)), `age ran: ${why}`);
  assert.ok(!existsSync(s.out), `output directory created: ${why}`);
  assert.equal(readFileSync(join(s.dir, 'received'), { flag: 'a+' }).length, 0, why);
};
const manifestOf = (s: Restore) => `${s.artifact}.manifest.json`;
const setManifest = (s: Restore, patch: Record<string, unknown>) =>
  writeFileSync(manifestOf(s), JSON.stringify({ ...s.info, ...patch }));

test('E-1: a missing external digest is refused for plan and run before anything is read or contacted', () => {
  for (const cmd of ['plan', 'run']) {
    const s = restoreSetup();
    const r = restore(s, cmd, [], {}, s.args, null);
    assert.equal(r.code, 2, r.output);
    assert.match(r.output, /--expected-sha256/);
    assert.ok(!existsSync(s.log), 'a database or age stand-in was contacted');
    never(s, cmd);
  }
});

test('E-1: empty, truncated, over-long, non-hex, prefixed and padded digests are refused', () => {
  const good = sha(CIPHERTEXT);
  const bad = [
    '',
    good.slice(1),
    good + '0',
    'g'.repeat(64),
    `0x${good.slice(2)}`,
    ` ${good.slice(1)}`,
    `${good}\n`,
    good.slice(0, 40),
    `${good.slice(0, 63)}-`,
  ];
  for (const digest of bad) {
    const s = restoreSetup();
    const r = restore(s, 'run', ['--expected-sha256', digest]);
    assert.equal(r.code, 2, `${JSON.stringify(digest)}: ${r.output}`);
    assert.ok(!existsSync(s.log), JSON.stringify(digest));
    never(s, JSON.stringify(digest));
  }
  // `--expected-sha256` as the last argument, with no value at all.
  const s = restoreSetup();
  const noValue = spawnSync('bash', [RESTORE, 'plan', ...s.args, '--expected-sha256'], {
    env: s.env,
    encoding: 'utf8',
  });
  assert.equal(noValue.status, 2, `${noValue.stdout}${noValue.stderr}`);
});

test('E-1: a wrong digest is refused before decryption even though the manifest agrees with the artifact', () => {
  const s = restoreSetup();
  const r = restore(s, 'run', ['--expected-sha256', sha('some other artifact')]);
  assert.equal(r.code, 2, r.output);
  assert.match(r.output, /validation failed/);
  never(s, 'wrong digest');
  const plan = restoreSetup();
  assert.equal(restore(plan, 'plan', ['--expected-sha256', '0'.repeat(64)]).code, 2);
});

test('E-1: the correct digest is accepted, in lower or upper case, and age consumes exactly those bytes', () => {
  for (const digest of [sha(CIPHERTEXT), sha(CIPHERTEXT).toUpperCase()]) {
    const s = restoreSetup();
    const r = restore(s, 'run', ['--expected-sha256', digest]);
    assert.equal(r.code, 0, r.output);
    assert.deepEqual(consumed(s), [sha(CIPHERTEXT)]);
    assert.match(reportOf(s), new RegExp(`sha256=${sha(CIPHERTEXT)}`));
  }
  const plan = restoreSetup();
  assert.equal(restore(plan, 'plan', ['--expected-sha256', sha(CIPHERTEXT)]).code, 0);
});

test('E-1: artifact replaced while the manifest is unchanged is refused', () => {
  const s = restoreSetup();
  writeFileSync(s.artifact, OTHER_TEXT); // same length, manifest still names the original
  const r = restore(s);
  assert.equal(r.code, 2, r.output);
  never(s, 'artifact replaced');
});

test('E-1: manifest replaced while the artifact is unchanged is refused even though the external digest matches the artifact', () => {
  const s = restoreSetup();
  setManifest(s, { sha256: sha(OTHER_TEXT) });
  const r = restore(s);
  assert.equal(r.code, 2, r.output);
  never(s, 'manifest replaced');
  // Manifest claiming a different size, migration count or object name never rescues a digest match.
  for (const patch of [{ bytes: CIPHERTEXT.length + 1 }, { object: 'daily/other.dump.age' }]) {
    const t = restoreSetup();
    setManifest(t, patch);
    assert.equal(restore(t).code, 2);
    never(t, JSON.stringify(patch));
  }
});

test('E-1: artifact AND manifest replaced together (the store-write attacker) is refused with the operator digest', () => {
  const s = restoreSetup();
  writeFileSync(s.artifact, OTHER_TEXT);
  setManifest(s, { sha256: sha(OTHER_TEXT) }); // internally consistent forgery
  // Without the external digest the forgery is not even considered ...
  const without = restore(s, 'run', [], {}, s.args, null);
  assert.equal(without.code, 2, without.output);
  // ... and with the digest the operator recorded for the REAL artifact it is rejected.
  const r = restore(s, 'run', ['--expected-sha256', sha(CIPHERTEXT)]);
  assert.equal(r.code, 2, r.output);
  never(s, 'consistent forgery');
  assert.ok(!consumed(s).includes(sha(OTHER_TEXT)), 'forged bytes reached age');
});

test('E-1: the manifest digest is never used as a fallback by any entry point or helper path', () => {
  const text = read(RESTORE);
  const helper = /read -r -d '' PYHELPER <<'PY' \|\| true\n([\s\S]*?)\nPY\n/.exec(text)?.[1] ?? '';
  // Exactly one place hands an artifact to the validator and one to the decryptor.
  assert.equal(text.match(/^ {2}check_artifact$/gm)?.length, 1);
  assert.equal(text.match(/helper decrypt /g)?.length, 1);
  assert.match(text, /helper decrypt "\$ARTIFACT" "\$EXPECTED"/);
  assert.ok(!/helper decrypt "\$ARTIFACT" "\$SHA"/.test(text));
  // The digest check precedes any call that reads the artifact, and cleanup alone is exempt.
  const gate = text.indexOf('[[ "$EXPECTED" =~ ^[0-9a-fA-F]{64}$ ]]');
  assert.ok(gate > 0 && gate < text.indexOf('check_artifact\n  helper outcheck'));
  assert.match(text, /if \[ "\$cmd" != cleanup \]; then\n {2}# E-1/);
  // The helper itself refuses to validate or decrypt without a well-formed external digest.
  assert.ok(helper.includes("if not re.fullmatch('[0-9a-f]{64}',expected or ''): stop()"));
  assert.ok(helper.includes('if expected!=digest: stop()'));
  assert.ok(helper.includes('if digest!=sha: stop()'));
  // Driving the helper directly without a digest fails closed.
  const s = restoreSetup();
  for (const expected of ['', 'A'.repeat(64), sha('x')]) {
    const r = spawnSync(
      PYTHON,
      ['-I', '-c', helper, 'check', s.artifact, s.manifest, s.identity, ROOT, expected],
      { env: { PATH: '/usr/bin:/bin', NOOK_RESTORE_TMPDIR: s.tmp }, encoding: 'utf8' },
    );
    assert.equal(r.status, 2, `expected=${JSON.stringify(expected)}`);
    assert.equal(r.stdout, '');
  }
  const ok = spawnSync(
    PYTHON,
    ['-I', '-c', helper, 'check', s.artifact, s.manifest, s.identity, ROOT, sha(CIPHERTEXT)],
    { env: { PATH: '/usr/bin:/bin', NOOK_RESTORE_TMPDIR: s.tmp }, encoding: 'utf8' },
  );
  assert.equal(ok.status, 0);
});

test('E-1: cleanup needs no artifact digest and still requires its receipt', () => {
  const s = restoreSetup();
  assert.equal(restore(s, 'run').code, 0);
  const args = s.args.filter(
    (a, i, all) =>
      !['--artifact', '--manifest', '--identity-file'].some((o) => a === o || all[i - 1] === o),
  );
  const r = restore(s, 'cleanup', [], {}, args, null);
  assert.equal(r.code, 0, r.output);
});

const KEY_TEXT = 'SYNTHETIC_IDENTITY_CONTENT';
test('E-2: a valid identity reaches age as an inherited descriptor, not as a pathname', () => {
  const s = restoreSetup();
  const r = restore(s);
  assert.equal(r.code, 0, r.output);
  const line = /^age key_arg=(\S*) key_sha=(\S*)$/m.exec(calls(s));
  assert.ok(line, calls(s));
  assert.match(line[1] ?? '', /^\/dev\/fd\/\d+$/);
  assert.equal(line[2], sha(KEY_TEXT), 'age received different identity bytes');
  assert.ok(!calls(s).includes(s.identity), 'identity pathname reached age');
  assert.ok(!calls(s).includes(KEY_TEXT), 'identity bytes were logged');
});

test('E-2: a wrong identity is refused by age and the restore fails without retaining diagnostics', () => {
  const s = restoreSetup({
    ageHook: () =>
      `[ "$keysum" = ${q(sha('THE_RIGHT_KEY'))} ] || { echo 'age: no identity matched' >&2; exit 1; }`,
  });
  const r = restore(s);
  assert.notEqual(r.code, 0, r.output);
  assert.match(reportOf(s), /^FAIL stage=decrypt_restore/);
  assert.ok(!r.output.includes('no identity matched'));
});

test('E-2: a symlinked identity is refused, even to a valid key', () => {
  const s = restoreSetup();
  const real = join(s.dir, 'real-key');
  writeFileSync(real, KEY_TEXT, { mode: 0o600 });
  const link = join(s.dir, 'link-key');
  symlinkSync(real, link);
  const args = s.args.map((a) => (a === s.identity ? link : a));
  const r = restore(s, 'run', [], {}, args);
  assert.equal(r.code, 2, r.output);
  never(s, 'symlink identity');
});

test('E-2: unsafe parent directories of the identity are refused (writable ancestor, symlinked ancestor)', () => {
  const s = restoreSetup();
  const loose = join(s.dir, 'loose');
  mkdirSync(loose);
  chmodSync(loose, 0o777);
  writeFileSync(join(loose, 'id'), KEY_TEXT, { mode: 0o600 });
  const viaLoose = s.args.map((a) => (a === s.identity ? join(loose, 'id') : a));
  const a = restore(s, 'run', [], {}, viaLoose);
  assert.equal(a.code, 2, a.output);
  never(s, 'world-writable parent');
  const t = restoreSetup();
  const realDir = join(t.dir, 'keys');
  mkdirSync(realDir, { mode: 0o700 });
  writeFileSync(join(realDir, 'id'), KEY_TEXT, { mode: 0o600 });
  const linkDir = join(t.dir, 'keys-link');
  symlinkSync(realDir, linkDir);
  const viaLink = t.args.map((x) => (x === t.identity ? join(linkDir, 'id') : x));
  const b = restore(t, 'run', [], {}, viaLink);
  assert.equal(b.code, 2, b.output);
  never(t, 'symlinked parent');
});

test('E-2: identity replaced between validation and use is refused and the replacement is never given to age', () => {
  const swapped = restoreSetup({
    hook: (p) =>
      `printf ATTACKER_KEY > ${q(join(p.dir, 'k.new'))} && chmod 600 ${q(join(p.dir, 'k.new'))} && mv -f ${q(join(p.dir, 'k.new'))} ${q(join(p.dir, 'identity.txt'))}`,
  });
  const r = restore(swapped);
  assert.notEqual(r.code, 0, r.output);
  assert.ok(
    !calls(swapped).includes(`key_sha=${sha('ATTACKER_KEY')}`),
    'replacement identity reached age',
  );
  assert.ok(!/^age/m.test(calls(swapped)));
  const edited = restoreSetup({ hook: (p) => `printf X >> ${q(join(p.dir, 'identity.txt'))}` });
  const e = restore(edited);
  assert.notEqual(e.code, 0, e.output);
  assert.ok(!/^age/m.test(calls(edited)));
  const link = restoreSetup({
    hook: (p) =>
      `rm -f ${q(join(p.dir, 'identity.txt'))}; ln -s ${q(join(p.dir, 'victim.txt'))} ${q(join(p.dir, 'identity.txt'))}`,
  });
  const l = restore(link);
  assert.notEqual(l.code, 0, l.output);
  assert.ok(!/^age/m.test(calls(link)));
});

test('E-2: identity file permission, ownership shape, link count and size are enforced', () => {
  const cases: Array<[string, (s: Restore) => void]> = [
    ['0644', (s) => chmodSync(s.identity, 0o644)],
    ['0640', (s) => chmodSync(s.identity, 0o640)],
    ['0620', (s) => chmodSync(s.identity, 0o620)],
    ['0400', (s) => chmodSync(s.identity, 0o400)],
    ['empty', (s) => writeFileSync(s.identity, '')],
    ['oversized', (s) => writeFileSync(s.identity, 'K'.repeat(8193), { mode: 0o600 })],
    ['hard-linked', (s) => spawnSync('ln', [s.identity, join(s.dir, 'second-name')])],
  ];
  for (const [name, mutate] of cases) {
    const s = restoreSetup();
    mutate(s);
    const r = restore(s);
    assert.equal(r.code, 2, `${name}: ${r.output}`);
    never(s, name);
  }
  // The maximum accepted size is accepted.
  const ok = restoreSetup();
  writeFileSync(ok.identity, 'K'.repeat(8192), { mode: 0o600 });
  assert.equal(restore(ok).code, 0);
  assert.equal(/key_sha=(\S+)/.exec(calls(ok))?.[1], sha('K'.repeat(8192)));
});

test('E-2: identity bytes never appear in argv, logs, reports or the environment given to age; descriptors are closed', () => {
  const s = restoreSetup();
  const r = restore(s);
  assert.equal(r.code, 0, r.output);
  const everything = [calls(s), reportOf(s), read(join(s.out, 'receipt.json')), r.output].join(
    '\n',
  );
  assert.ok(!everything.includes(KEY_TEXT));
  // age's shell sees 0,1,2, the key pipe and two descriptors of its own `ls $(...)` probe (substitution
  // pipe and directory handle): nothing else is inherited from the helper.
  const fds = (/^age fds=(.*)$/m.exec(calls(s))?.[1] ?? '').trim().split(/\s+/).map(Number);
  const keyFd = Number(/key_arg=\/dev\/fd\/(\d+)/.exec(calls(s))?.[1]);
  assert.ok(fds.includes(keyFd));
  assert.ok(fds.filter((n) => n > 2 && n !== keyFd).length <= 2, `leaked descriptors: ${fds}`);
  // The key pipe's write end is closed in parent and child: age read to EOF instead of hanging (30s limit).
  assert.equal(/key_sha=(\S+)/.exec(calls(s))?.[1], sha(KEY_TEXT));
  assert.deepEqual(readdirSync(s.tmp), []);
});

// ---------------------------------------------------------------------------------------------
// Phase 7A: audit findings F-1..F-6 and the pipe-capacity assumption
// ---------------------------------------------------------------------------------------------
const KEYS_OK = sha(KEY_TEXT);
const keySeen = (s: Restore) => /key_sha=(\S+)/.exec(calls(s))?.[1];
const withIdentity = (s: Restore, id: string) => s.args.map((a) => (a === s.identity ? id : a));
const py = (v: string) => JSON.stringify(v);
/** An identity inside its own directory, so that the directory itself can be attacked. */
function keyDir(dir: string, mode = 0o700, content = KEY_TEXT) {
  mkdirSync(dir, { recursive: true });
  chmodSync(dir, mode);
  const id = join(dir, 'id');
  writeFileSync(id, content, { mode: 0o600 });
  return id;
}
function helperSource() {
  const m = /read -r -d '' PYHELPER <<'PY' \|\| true\n([\s\S]*?)\nPY\n/.exec(read(RESTORE));
  assert.ok(m);
  return m[1]!;
}
function checkWith(s: Restore, identity: string, root: string) {
  return spawnSync(
    PYTHON,
    ['-I', '-c', helperSource(), 'check', s.artifact, s.manifest, identity, root, sha(CIPHERTEXT)],
    { env: { PATH: '/usr/bin:/bin', NOOK_RESTORE_TMPDIR: s.tmp }, encoding: 'utf8' },
  ).status;
}

test('F-2: symlink/.. traversal is refused, so the validated and opened directories cannot differ', () => {
  const s = restoreSetup();
  keyDir(join(s.dir, 'open'), 0o777);
  mkdirSync(join(s.dir, 'open', 'sub'), { mode: 0o700 });
  mkdirSync(join(s.dir, 'safe'), { mode: 0o700 });
  symlinkSync(join(s.dir, 'open', 'sub'), join(s.dir, 'safe', 'hop'));
  const r = restore(s, 'run', [], {}, withIdentity(s, `${s.dir}/safe/hop/../id`));
  assert.equal(r.code, 2, r.output);
  never(s, 'symlink/..');
});
test('F-2: relative paths and ".", ".." or empty components are refused even when they name a safe key', () => {
  const s = restoreSetup();
  keyDir(join(s.dir, 'k'));
  assert.equal(checkWith(s, join(s.dir, 'k', 'id'), join(s.dir, 'attacker')), 0, 'control');
  for (const id of [
    `${s.dir}/k/./id`,
    `${s.dir}/k/../k/id`,
    `${s.dir}//k/id`,
    `${s.dir}/k/id/`,
    `${s.dir}/k/id/.`,
  ]) {
    const r = restore(s, 'plan', [], {}, withIdentity(s, id));
    assert.equal(r.code, 2, `${id}: ${r.output}`);
  }
  const rel = spawnSync(
    'bash',
    [RESTORE, 'plan', ...withIdentity(s, 'k/id'), '--expected-sha256', sha(CIPHERTEXT)],
    { cwd: s.dir, env: s.env, encoding: 'utf8' },
  );
  assert.equal(rel.status, 2, rel.stderr);
});

/** Runs `attack` inside the helper at the moment the identity leaf is about to be opened. */
const atLeafOpen = (attack: string) => `import os
_open=os.open;_done=[]
def _o(path,flags,mode=0o777,*,dir_fd=None):
 if dir_fd is not None and path=='id' and not _done:
  _done.append(1)
  ${attack}
 return _open(path,flags,mode,dir_fd=dir_fd)
os.open=_o`;
test('F-2: the parent directory replaced between validation and open: the verified directory is still the one read', () => {
  const evil = 'ATTACKER_KEY';
  const s: Restore = restoreSetup({
    py: {
      cmd: 'decrypt',
      code: (p) => {
        const k = join(p.dir, 'k');
        return atLeafOpen(
          `os.rename(${py(k)},${py(k + '.moved')});os.rename(${py(k + '.evil')},${py(k)})`,
        );
      },
    },
  });
  const id = keyDir(join(s.dir, 'k'));
  keyDir(join(s.dir, 'k.evil'), 0o700, evil);
  const r = restore(s, 'run', [], {}, withIdentity(s, id));
  assert.equal(r.code, 0, r.output);
  assert.equal(read(id), evil, 'the swap did not happen');
  assert.equal(keySeen(s), KEYS_OK, 'age did not receive the key from the verified directory');
});
test('F-2: the identity replaced by a symlink just before the open is refused', () => {
  for (const cmd of ['check', 'decrypt']) {
    const s: Restore = restoreSetup({
      py: {
        cmd,
        code: (p) => {
          const id = join(p.dir, 'k', 'id');
          return atLeafOpen(
            `os.rename(${py(id)},${py(id + '.real')});os.symlink('id.real',${py(id)})`,
          );
        },
      },
    });
    const id = keyDir(join(s.dir, 'k'));
    const r = restore(s, 'run', [], {}, withIdentity(s, id));
    assert.notEqual(r.code, 0, `${cmd}: ${r.output}`);
    assert.ok(!/^age/m.test(calls(s)), cmd);
    assert.ok(lstatSync(id).isSymbolicLink(), 'the swap did not happen');
  }
});

/** Runs `attack` inside the helper right after the identity's bytes were first read. */
const afterKeyRead = (path: string, attack: string) => `import os
_read=os.read;_done=[];_ino=os.stat(${py(path)}).st_ino
def _r(fd,n):
 b=_read(fd,n)
 if b and not _done and os.fstat(fd).st_ino==_ino:
  _done.append(1)
  ${attack}
 return b
os.read=_r`;
const idPath = (p: Paths) => join(p.dir, 'identity.txt');
test('F-6: a same-size in-place rewrite while the identity is read is refused (post-read fstat)', () => {
  for (const cmd of ['check', 'decrypt']) {
    const s = restoreSetup({
      py: {
        cmd,
        code: (p) =>
          afterKeyRead(
            idPath(p),
            `f=open(${py(idPath(p))},'r+b');f.write(b'X');f.close();os.utime(${py(idPath(p))},(1,1))`,
          ),
      },
    });
    const r = restore(s);
    assert.notEqual(r.code, 0, `${cmd}: ${r.output}`);
    assert.ok(!/^age/m.test(calls(s)), cmd);
    assert.equal(read(s.identity)[0], 'X', 'the rewrite did not happen');
    if (cmd === 'check') never(s, 'rewrite during validation');
  }
});
test('F-2: the identity path replaced after the open never delivers the replacement', () => {
  const s = restoreSetup({
    py: {
      cmd: 'decrypt',
      code: (p) =>
        `import os\n_n=${py(idPath(p) + '.new')}\nfd=os.open(_n,os.O_WRONLY|os.O_CREAT,0o600);os.write(fd,b'ATTACKER_KEY');os.close(fd)\n` +
        afterKeyRead(idPath(p), `os.rename(_n,${py(idPath(p))})`),
    },
  });
  const r = restore(s);
  assert.notEqual(r.code, 0, r.output);
  assert.equal(read(s.identity), 'ATTACKER_KEY', 'the swap did not happen');
  assert.ok(!/^age/m.test(calls(s)));
});
test('F-6: an identity owned by another user is refused (ownership simulated at fstat)', () => {
  // Creating a file owned by another uid needs privileges, so only the metadata the helper sees is altered.
  const s = restoreSetup({
    py: {
      cmd: 'check',
      code: (p) => `import os
_fstat=os.fstat;_ino=os.stat(${py(idPath(p))}).st_ino
class _Other:
 def __init__(self,s): self.s=s
 def __getattr__(self,n): return self.s.st_uid+1 if n=='st_uid' else getattr(self.s,n)
def _f(fd):
 s=_fstat(fd)
 return _Other(s) if s.st_ino==_ino else s
os.fstat=_f`,
    },
  });
  const r = restore(s);
  assert.equal(r.code, 2, r.output);
  never(s, 'foreign owner');
});

test('F-4: an identity under the repository root is refused however the path is spelled', (t) => {
  const s = restoreSetup();
  const repo = join(s.dir, 'FakeRepo');
  const inside = keyDir(join(repo, 'secrets'));
  const outside = keyDir(join(s.dir, 'elsewhere'));
  assert.equal(checkWith(s, outside, repo), 0, 'control: outside the root');
  assert.equal(checkWith(s, inside, repo), 2, 'exact path');
  // The root itself may be given through an alias.
  symlinkSync(repo, join(s.dir, 'repo-link'));
  assert.equal(checkWith(s, inside, join(s.dir, 'repo-link')), 2, 'root through a symlink');
  assert.equal(checkWith(s, join(s.dir, 'repo-link', 'secrets', 'id'), repo), 2, 'symlink alias');
  const variants = {
    'case variant': inside.replace('/FakeRepo/', '/fakerepo/'),
    'macOS data-volume alias': `/System/Volumes/Data${inside}`,
  };
  for (const [name, alias] of Object.entries(variants)) {
    if (!existsSync(alias)) {
      t.diagnostic(`${name} does not exist on this filesystem; not exercised`);
      continue;
    }
    assert.equal(checkWith(s, alias, repo), 2, name);
    // The same spelling outside the root stays usable, so the refusal is the repository rule.
    assert.equal(checkWith(s, alias, join(s.dir, 'attacker')), 0, `${name} control`);
  }
});

const darwin = process.platform === 'darwin';
const acl = (...args: string[]) => assert.equal(spawnSync('/bin/chmod', args).status, 0);
test(
  'F-5: macOS ACLs that allow write access to an ancestor or any access to the identity are refused',
  {
    skip: darwin ? false : 'macOS ACLs only; other ACL models are a documented limitation',
  },
  () => {
    const cases: Array<[string, (s: Restore, id: string) => string, string, number]> = [
      ['parent: delete_child', (s) => join(s.dir, 'k'), 'everyone allow delete_child', 2],
      ['parent: add_file', (s) => join(s.dir, 'k'), 'everyone allow add_file', 2],
      ['grandparent: writesecurity', (s) => s.dir, 'everyone allow writesecurity', 2],
      ['identity: read', (_s, id) => id, 'everyone allow read', 2],
      ['output parent', (s) => s.parent, 'everyone allow add_subdirectory', 2],
      ['temporary directory', (s) => s.tmp, 'everyone allow add_file', 2],
      ['socket directory', (s) => s.socket, 'everyone allow add_file', 2],
      ['deny entry (as on home folders)', (s) => join(s.dir, 'k'), 'everyone deny delete', 0],
      ['read-only allow on a parent', (s) => join(s.dir, 'k'), 'everyone allow list,search', 0],
    ];
    for (const [name, target, entry, code] of cases) {
      const s = restoreSetup();
      const id = keyDir(join(s.dir, 'k'));
      const path = target(s, id);
      acl('+a', entry, path);
      try {
        const r = restore(s, 'plan', [], {}, withIdentity(s, id));
        assert.equal(r.code, code, `${name}: ${r.output}`);
      } finally {
        acl('-N', path);
      }
    }
  },
);

test('F-6: a repeated --expected-sha256 is refused in either order', () => {
  const good = sha(CIPHERTEXT);
  for (const pair of [
    ['0'.repeat(64), good],
    [good, '0'.repeat(64)],
    [good, good],
    ['', good],
  ]) {
    const s = restoreSetup();
    const r = restore(s, 'run', ['--expected-sha256', pair[0]!, '--expected-sha256', pair[1]!]);
    assert.equal(r.code, 2, r.output);
    assert.match(r.output, /only once/);
    never(s, pair.join());
  }
});

/** Leaves the key pipe with only 512 free bytes. `filler` records what the reader must drain first. */
const constrainedPipe = (p: Paths) => `import fcntl,os,signal
signal.alarm(20)  # a writer that blocks with no reader must fail the test, not hang it
_pipe=os.pipe;_done=[]
def _p():
 r,w=_pipe()
 if not _done:
  _done.append(1)
  fl=fcntl.fcntl(w,fcntl.F_GETFL);fcntl.fcntl(w,fcntl.F_SETFL,fl|os.O_NONBLOCK);n=0
  for size in (4096,1):
   while True:
    try: n+=os.write(w,b'F'*size)
    except BlockingIOError: break
  n-=len(os.read(r,512));fcntl.fcntl(w,fcntl.F_SETFL,fl)
  open(${py(join(p.dir, 'filler'))},'w').write(str(n))
 return r,w
os.pipe=_p`;
test('pipe: a key larger than the free pipe capacity is delivered without deadlock', () => {
  const s = restoreSetup({ py: { cmd: 'decrypt', code: constrainedPipe } });
  writeFileSync(s.identity, 'K'.repeat(8192), { mode: 0o600 });
  const r = restore(s);
  assert.equal(r.code, 0, r.output);
  const filler = Number(read(join(s.dir, 'filler')));
  assert.ok(filler > 0);
  assert.equal(keySeen(s), sha('F'.repeat(filler) + 'K'.repeat(8192)));
});
test('pipe: an age that exits without reading the key fails closed without hanging', () => {
  const s = restoreSetup({ py: { cmd: 'decrypt', code: constrainedPipe } });
  writeFileSync(s.identity, 'K'.repeat(8192), { mode: 0o600 });
  shim(s.bin, 'age', 'sleep 1; exit 0');
  const started = Date.now();
  const r = restore(s);
  assert.equal(r.code, 2, r.output);
  assert.match(reportOf(s), /^FAIL stage=decrypt_restore/);
  // A writer holding its own read end blocks until the 20 s alarm; EPIPE returns as soon as age exits.
  assert.ok(Date.now() - started < 15000, 'the key writer hung instead of receiving EPIPE');
});

test('F-6: an identity that is not a regular file is refused (file type simulated at fstat)', () => {
  // A real FIFO or directory is also caught by the size or link checks, so only the type is altered here.
  const s = restoreSetup({
    py: {
      cmd: 'check',
      code: (p) => `import os,stat
_fstat=os.fstat;_ino=os.stat(${py(idPath(p))}).st_ino
class _Fifo:
 def __init__(self,s): self.s=s
 def __getattr__(self,n): return stat.S_IFIFO|0o600 if n=='st_mode' else getattr(self.s,n)
def _f(fd):
 s=_fstat(fd)
 return _Fifo(s) if s.st_ino==_ino else s
os.fstat=_f`,
    },
  });
  const r = restore(s);
  assert.equal(r.code, 2, r.output);
  never(s, 'non-regular identity');
});

test(
  'F-5: a write ACL added to the report directory during the run stops further writes into it',
  { skip: darwin ? false : 'macOS ACLs only' },
  () => {
    const s = restoreSetup({
      ageHook: (p) => `/bin/chmod +a 'everyone allow add_file' ${q(p.out)}`,
    });
    try {
      const r = restore(s);
      assert.notEqual(r.code, 0, r.output);
      assert.doesNotMatch(reportOf(s), /^PASS/m);
    } finally {
      acl('-N', s.out);
    }
  },
);

// F-1: the digest is produced from the ciphertext stream and leaves through the job's stdout.
const RECORD = /^NOOK-ARTIFACT-DIGEST v1 name=(\S+) bytes=(\d+) sha256=([0-9a-f]{64})$/gm;
const records = (output: string) => [...output.matchAll(RECORD)];
function published(s: Backup, tier = 'daily') {
  const name = readdirSync(join(s.volume, tier)).find((n) => n.startsWith('nook-'))!;
  const artifact = join(s.volume, tier, name, `${name}.dump.age`);
  return { artifact, manifest: `${artifact}.manifest.json` };
}
test('F-1: the job emits exactly one digest record matching the encrypted bytes of every tier', () => {
  const s = backupSetup({ tiers: '7 01' });
  const r = runBackup(s);
  assert.equal(r.code, 0, r.output);
  const found = records(r.output);
  assert.equal(found.length, 1, r.output);
  const [, name, bytes, digest] = found[0]!;
  for (const tier of ['daily', 'weekly', 'monthly']) {
    const p = published(s, tier);
    assert.equal(basename(p.artifact), name);
    assert.equal(sha(readFileSync(p.artifact)), digest);
    assert.equal(readFileSync(p.artifact).length, Number(bytes));
  }
});
test('F-1: bytes altered on the volume before publication stop the job; the altered bytes are never blessed', () => {
  const s = backupSetup();
  shim(
    s.bin,
    'python3',
    `[ "$2" != publish ] || for f in "$3"/*.dump.age; do printf TAMPERED >> "$f"; done\nexec ${PYTHON} "$@"`,
  );
  const r = runBackup(s);
  assert.equal(r.code, 1, r.output);
  assert.equal(records(r.output).length, 0, r.output);
  assert.ok(!r.output.includes('Backup published'));
  assert.equal(assertOnlyCompletePairsVisible(s.volume).length, 0);
});
test('F-1: a digest step that succeeds with a malformed digest fails at digest generation', () => {
  for (const output of ['', 'junk', 'A'.repeat(64), '0'.repeat(63)]) {
    const s = backupSetup();
    shim(
      s.bin,
      'python3',
      `case "$3" in *NOOK_STREAM_DIGEST*) cat > "$4"; printf %s ${q(output)}; exit 0;; esac\nexec ${PYTHON} "$@"`,
    );
    const r = runBackup(s);
    assert.equal(r.code, 1, r.output);
    assert.match(r.output, /artifact digest generation failed/);
    assert.equal(records(r.output).length, 0, r.output);
  }
});

test('F-1: digest failure or an unwritable output channel never reports success', () => {
  for (const behaviour of ['exit 1', 'cat >/dev/null; echo not-a-digest', 'cat >/dev/null']) {
    const s = backupSetup();
    shim(
      s.bin,
      'python3',
      `case "$3" in *NOOK_STREAM_DIGEST*) ${behaviour}; exit;; esac\nexec ${PYTHON} "$@"`,
    );
    const r = runBackup(s);
    assert.equal(r.code, 1, `${behaviour}: ${r.output}`);
    assert.ok(!r.output.includes('Backup published'), behaviour);
    assert.equal(assertOnlyCompletePairsVisible(s.volume).length, 0, behaviour);
  }
  const closed = backupSetup();
  const r = spawnSync('bash', ['-c', 'bash "$1" >&-', 'x', BACKUP], {
    env: closed.env,
    encoding: 'utf8',
  });
  assert.notEqual(r.status, 0, r.stderr);
  assert.match(r.stderr, /cannot emit artifact digest/);
});
test('F-1: the recorded digest restores the genuine pair and rejects a forged artifact plus manifest', () => {
  const b = backupSetup();
  const run = runBackup(b);
  assert.equal(run.code, 0, run.output);
  const recorded = records(run.output)[0]![3]!; // what the operator keeps outside the volume
  const p = published(b);
  const s = restoreSetup();
  const args = s.args.map((a) =>
    a === s.artifact ? p.artifact : a === s.manifest ? p.manifest : a,
  );
  const genuine = restore(s, 'plan', [], {}, args, recorded);
  assert.equal(genuine.code, 0, genuine.output);
  const info = JSON.parse(read(p.manifest));
  // Manifest alone replaced.
  writeFileSync(p.manifest, JSON.stringify({ ...info, sha256: sha('forged') }));
  assert.equal(restore(s, 'plan', [], {}, args, recorded).code, 2);
  // Self-consistent forgery of both.
  const forged = 'F'.repeat(info.bytes);
  writeFileSync(p.artifact, forged);
  writeFileSync(p.manifest, JSON.stringify({ ...info, sha256: sha(forged) }));
  const t = restore(s, 'run', [], {}, args, recorded);
  assert.equal(t.code, 2, t.output);
  never(s, 'forged pair');
});
test('F-1/F-3: the documentation offers no manifest-sourced digest and no bare age restore', () => {
  const doc = read(join(ROOT, 'docs/ops/BACKUP_RESTORE.md'));
  assert.ok(!/age\s+(-d|--decrypt)[^\n]*\|\s*pg_restore/.test(doc));
  assert.ok(doc.includes('NOOK-ARTIFACT-DIGEST v1'));
  assert.match(doc, /Never take the digest from the manifest/);
});
