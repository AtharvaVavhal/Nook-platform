#!/usr/bin/env node
// Packages one Nook service from a commit on main exactly as the verified releases did. Dry run unless --confirm.
//   node scripts/ops/release.mjs <api|migrate|photo-backup|staff|resident|platform> <sha> [--confirm]
import { execFileSync, spawnSync } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statfsSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = resolve(fileURLToPath(import.meta.url), '../../..');
const API_BASE = 'https://api.trynook.in/api/v1';
export const MINIMUM_FREE_BYTES = 500 * 1024 * 1024;

export const TARGETS = {
  api: { railway: 'nook-api' },
  migrate: { railway: 'nook-migrate' },
  'photo-backup': { railway: 'nook-photo-backup' },
  staff: { vercel: 'nook-staff', workspace: '@nook/web', app: 'apps/web' },
  resident: { vercel: 'nook-resident' },
  // The Super Admin console. Needs its own Vercel project (nook-platform) and vercelProjectIds.platform in the release settings.
  platform: { vercel: 'nook-platform', workspace: '@nook/platform', app: 'apps/platform' },
};

/** Hosting account identifiers are kept outside this public repository. */
export function readSettings(
  path = process.env.NOOK_RELEASE_SETTINGS ?? join(homedir(), 'nook-ops/release-settings.json'),
) {
  if (!existsSync(path)) throw new Error(`Missing release settings file: ${path}`);
  return JSON.parse(readFileSync(path, 'utf8'));
}

function required(value, name) {
  if (typeof value !== 'string' || !value) throw new Error(`Release settings need ${name}`);
  return value;
}

const run = (command, args, options = {}) =>
  execFileSync(command, args, { encoding: 'utf8', cwd: REPO, ...options });

export function renderDockerfile(target, sha) {
  const template = readFileSync(
    join(REPO, 'docs/production/deploy-kit/images', `${target}.Dockerfile`),
    'utf8',
  );
  if (!template.includes('__REVISION__')) throw new Error(`${target}: no revision placeholder`);
  return template.replace('__REVISION__', sha);
}

/** Writes the upload directory for a target. Uploads nothing. Returns the command that would. */
export function packageRelease(target, sha, directory, settings) {
  const spec = TARGETS[target];
  if (!spec) throw new Error(`Unknown target. Use one of: ${Object.keys(TARGETS).join(', ')}`);
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error('Give the full 40-character commit id');
  const account = spec.railway
    ? { project: required(settings?.railwayProjectId, 'railwayProjectId') }
    : {
        orgId: required(settings?.vercelOrgId, 'vercelOrgId'),
        scope: required(settings?.vercelScope, 'vercelScope'),
        projectId: required(settings?.vercelProjectIds?.[target], `vercelProjectIds.${target}`),
      };
  const source = join(directory, 'source');
  mkdirSync(source, { recursive: true });
  const archive = join(directory, 'source.tar');
  run('git', ['archive', '--format=tar', '-o', archive, sha]);
  run('tar', ['-xf', archive, '-C', source]);
  rmSync(archive);

  if (spec.railway) {
    if (existsSync(join(source, 'Dockerfile')))
      throw new Error('The commit already has a root Dockerfile; check it before releasing');
    writeFileSync(join(source, 'Dockerfile'), renderDockerfile(target, sha));
    if (target === 'photo-backup')
      cpSync(
        join(REPO, 'docs/production/deploy-kit/images/photo-backup.railway.json'),
        join(source, 'railway.json'),
      );
    return {
      directory: source,
      command: [
        'railway',
        [
          'up',
          '--project',
          account.project,
          '--service',
          spec.railway,
          '--environment',
          'production',
          '--ci',
          '-m',
          `Nook ${sha.slice(0, 7)}`,
        ],
      ],
    };
  }

  const link = JSON.stringify({
    projectId: account.projectId,
    orgId: account.orgId,
    projectName: spec.vercel,
  });
  const command = ['vercel', ['deploy', '--prod', '--yes', '--scope', account.scope]];
  if (target === 'resident') {
    mkdirSync(join(source, '.vercel'));
    writeFileSync(join(source, '.vercel/project.json'), link);
    return { directory: source, command };
  }

  // The staff and Super Admin apps are built here and uploaded as static files.
  if (
    readFileSync(join(source, 'package-lock.json'), 'utf8') !==
    readFileSync(join(REPO, 'package-lock.json'), 'utf8')
  )
    throw new Error(
      'This checkout has different dependencies from the commit; check it out and run npm ci',
    );
  symlinkSync(join(REPO, 'node_modules'), join(source, 'node_modules'));
  run('npm', ['run', 'build', '--workspace', spec.workspace], {
    cwd: source,
    env: { ...process.env, VITE_API_BASE: API_BASE },
    stdio: 'pipe',
  });
  const output = join(directory, 'static');
  cpSync(join(source, spec.app, 'dist'), output, { recursive: true });
  const config = JSON.parse(readFileSync(join(source, spec.app, 'vercel.json'), 'utf8'));
  for (const key of [
    '$schema',
    'framework',
    'installCommand',
    'buildCommand',
    'outputDirectory',
    'build',
  ])
    delete config[key];
  writeFileSync(join(output, 'vercel.json'), JSON.stringify({ ...config, version: 2 }, null, 2));
  mkdirSync(join(output, '.vercel'));
  writeFileSync(join(output, '.vercel/project.json'), link);
  return { directory: output, command };
}

export function assertEnoughDisk(path = tmpdir()) {
  const { bavail, bsize } = statfsSync(path);
  if (bavail * bsize < MINIMUM_FREE_BYTES)
    throw new Error(
      `Only ${Math.floor((bavail * bsize) / 1048576)} MiB free; free disk space first`,
    );
}

function assertReleasable(sha) {
  run('git', ['fetch', '-q', 'origin', 'main']);
  if (
    spawnSync('git', ['merge-base', '--is-ancestor', sha, 'origin/main'], { cwd: REPO }).status !==
    0
  )
    throw new Error('That commit is not on origin/main');
  const runs = JSON.parse(
    run('gh', ['run', 'list', '--commit', sha, '--workflow', 'CI', '--json', 'conclusion']),
  );
  if (!runs.some((item) => item.conclusion === 'success'))
    throw new Error('CI has not passed on that commit');
}

function main() {
  const args = process.argv.slice(2);
  const confirm = args.includes('--confirm');
  const [target, sha] = args.filter((arg) => arg !== '--confirm');
  if (!TARGETS[target] || !/^[0-9a-f]{40}$/.test(sha ?? ''))
    throw new Error(`Use: release.mjs <${Object.keys(TARGETS).join('|')}> <full sha> [--confirm]`);
  assertEnoughDisk();
  assertReleasable(sha);
  const directory = mkdtempSync(join(tmpdir(), 'nook-release-'));
  try {
    const release = packageRelease(target, sha, directory, readSettings());
    const [command, commandArgs] = release.command;
    console.log(`Packaged ${target} from ${sha.slice(0, 7)}`);
    console.log(`Would run: ${command} ${commandArgs.join(' ')}`);
    if (!confirm) {
      console.log('DRY RUN: nothing was uploaded. Add --confirm to deploy.');
      return;
    }
    const result = spawnSync(command, commandArgs, { cwd: release.directory, stdio: 'inherit' });
    if (result.status !== 0) throw new Error('Deployment command failed; follow the rollback plan');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`STOP: ${error.message}`);
    process.exitCode = 2;
  }
}
