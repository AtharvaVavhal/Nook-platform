/* eslint-disable @typescript-eslint/no-explicit-any -- untyped script modules */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { SHEET_COLUMNS, setupSheet, sheetCell } from '../src/resident/financial-setup.rules.js';

const releasePath = '../../../scripts/ops/release.mjs';
const importerPath = '../../../scripts/ops/financial-setup-import.mjs';

test('the downloaded sheet has the importer columns and nothing filled in but identity', async () => {
  const importer: any = await import(importerPath);
  assert.deepEqual([...SHEET_COLUMNS], importer.COLUMNS);
  const rows = importer.readSheet(
    setupSheet([
      {
        bookingId: '11111111-1111-4111-8111-111111111111',
        residentId: '22222222-2222-4222-8222-222222222222',
        residentName: 'Synthetic, "Quoted" Resident',
        floorLabel: '3',
        roomLabel: '301',
        bedLabel: 'A',
      },
    ]),
  );
  assert.equal(rows[0].resident_name, 'Synthetic, "Quoted" Resident');
  assert.equal(rows[0].monthly_rent, '');
  assert.equal(rows[0].first_billing_month, '');
  assert.equal(importer.checkRow(rows[0]).state, 'INCOMPLETE');
});

test('text a spreadsheet could run as a formula is neutralised', () => {
  for (const text of [
    '=1+1',
    '+1',
    '-1',
    '@SUM(A1)',
    '  =HYPERLINK("x")',
    '\t=1',
    '\r=1',
    '\n=1',
    '＝1+1',
  ])
    assert.ok(sheetCell(text).startsWith(`"'`), JSON.stringify(text));
  assert.equal(sheetCell('Anita Rao'), '"Anita Rao"');
});

test('release packaging adds the verified Dockerfile for the commit and uploads nothing', async () => {
  const release: any = await import(releasePath);
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const expected: Record<string, string> = {
    api: '"scripts/ops/start-api.sh"',
    migrate: '"scripts/ops/migrate-with-tls-proxy.ts"',
    'photo-backup': '"scripts/ops/photo-backup.ts","backup"',
  };
  for (const [target, command] of Object.entries(expected)) {
    const dockerfile = release.renderDockerfile(target, sha);
    assert.ok(dockerfile.includes(`org.opencontainers.image.revision="${sha}"`), target);
    assert.ok(dockerfile.trimEnd().split('\n').at(-1)!.includes(command), target);
  }
  const settings = { railwayProjectId: 'synthetic-project' };
  const directory = mkdtempSync(join(tmpdir(), 'nook-release-test-'));
  try {
    const packaged = release.packageRelease('api', sha, directory, settings);
    assert.equal(
      readFileSync(join(packaged.directory, 'Dockerfile'), 'utf8'),
      release.renderDockerfile('api', sha),
    );
    assert.ok(existsSync(join(packaged.directory, 'scripts/ops/start-api.sh')));
    assert.ok(packaged.command[1].includes('nook-api'));
    assert.ok(packaged.command[1].includes('synthetic-project'));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  assert.throws(() => release.packageRelease('api', sha, directory, {}), /railwayProjectId/);
  assert.throws(() => release.packageRelease('staff', sha, directory, settings), /vercelOrgId/);
  assert.throws(() => release.readSettings(join(directory, 'absent.json')), /Missing release/);
  assert.throws(() => release.packageRelease('api', 'main', directory), /40-character/);
  assert.throws(() => release.packageRelease('database', sha, directory), /Unknown target/);
});

test('the Super Admin app is a release target: built static, its own Vercel project, headers kept, nothing uploaded', async () => {
  const release: any = await import(releasePath);
  assert.deepEqual(release.TARGETS.platform, {
    vercel: 'nook-platform',
    workspace: '@nook/platform',
    app: 'apps/platform',
  });
  // It must never share a project with the staff or resident apps.
  const projects = Object.values(release.TARGETS).map((t: any) => t.vercel ?? t.railway);
  assert.equal(new Set(projects).size, projects.length);
  assert.ok(!projects.includes('abc-superadmin'));
  const sha = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const settings = {
    vercelOrgId: 'synthetic-org',
    vercelScope: 'synthetic-scope',
    vercelProjectIds: { platform: 'synthetic-platform-project' },
  };
  // Without a project id for it, nothing is packaged.
  assert.throws(
    () => release.packageRelease('platform', sha, tmpdir(), { ...settings, vercelProjectIds: {} }),
    /vercelProjectIds\.platform/,
  );
  const directory = mkdtempSync(join(tmpdir(), 'nook-release-platform-'));
  try {
    const packaged = release.packageRelease('platform', sha, directory, settings);
    assert.ok(existsSync(join(packaged.directory, 'index.html')));
    const link = JSON.parse(readFileSync(join(packaged.directory, '.vercel/project.json'), 'utf8'));
    assert.deepEqual(link, {
      projectId: 'synthetic-platform-project',
      orgId: 'synthetic-org',
      projectName: 'nook-platform',
    });
    const config = JSON.parse(readFileSync(join(packaged.directory, 'vercel.json'), 'utf8'));
    assert.equal(config.version, 2);
    for (const build of ['build', 'buildCommand', 'installCommand', 'outputDirectory'])
      assert.equal(config[build], undefined, build);
    assert.deepEqual(packaged.command[1].slice(0, 3), ['deploy', '--prod', '--yes']);
    // The security headers travel with the upload: losing them would silently drop the CSP.
    const headers = Object.fromEntries(
      config.headers[0].headers.map((h: { key: string; value: string }) => [h.key, h.value]),
    );
    assert.match(headers['Content-Security-Policy'], /frame-ancestors 'none'/);
    assert.match(headers['Content-Security-Policy'], /connect-src https:\/\/api\.trynook\.in(;|$)/);
    // The production API address is baked in.
    const assets = join(packaged.directory, 'assets');
    const script = readdirSync(assets).find((file) => file.endsWith('.js'))!;
    assert.ok(readFileSync(join(assets, script), 'utf8').includes('https://api.trynook.in/api/v1'));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
