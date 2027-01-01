// Browser tests for the owner workspace: the production bundle, a synthetic local API and headless Chrome.
// Nothing here reaches a real server, and no environment file is read.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);

export const VIEWPORTS = [
  { name: 'desktop', width: 1440, height: 900 },
  { name: 'mobile', width: 390, height: 844 },
] as const;

export function findChrome(): string | null {
  const candidates = [
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ];
  return candidates.find((c): c is string => typeof c === 'string' && existsSync(c)) ?? null;
}

export function buildProduction(extra: NodeJS.ProcessEnv = {}): string {
  const outDir = mkdtempSync(join(tmpdir(), 'nook-web-dist-'));
  const vite = join(dirname(require.resolve('vite/package.json')), 'bin', 'vite.js');
  const env: NodeJS.ProcessEnv = { ...process.env, NOOK_ISOLATED_TEST_RUN: '1' };
  delete env.VITE_API_BASE;
  delete env.VITE_PROPERTY_PROFILE;
  delete env.NODE_ENV;
  Object.assign(env, extra);
  execFileSync(process.execPath, [vite, 'build', '--outDir', outDir, '--emptyOutDir'], {
    cwd: APP_ROOT,
    env,
    stdio: 'pipe',
  });
  return outDir;
}

export interface ApiCall {
  method: string;
  /** Path below /api/v1, with its query string. */
  path: string;
  body: unknown;
  csrf: string | undefined;
}

export type Api = (call: ApiCall) => { status?: number; body: unknown } | undefined;

const TYPES: Record<string, string> = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.html': 'text/html',
};

function session(path: string): { status?: number; body: unknown } | undefined {
  if (path === '/auth/csrf') return { body: { data: { csrfToken: 'test-csrf' } } };
  if (path !== '/auth/me') return undefined;
  const user = {
    id: 'user-1',
    displayName: 'Test Owner',
    organization: { id: 'org-1', name: 'Test Hostel' },
    role: 'OWNER',
    passwordChangeRequired: false,
  };
  return { body: { data: { user } } };
}

/** A signed-in synthetic owner plus whatever the test answers. Unanswered paths are a 404. */
export async function serve(dist: string, api: Api) {
  const calls: ApiCall[] = [];
  const read = (request: IncomingMessage) =>
    new Promise<string>((resolve) => {
      let text = '';
      request.on('data', (chunk) => (text += chunk));
      request.on('end', () => resolve(text));
    });
  const server = createServer(async (request, response) => {
    const url = request.url ?? '/';
    if (url.startsWith('/api/v1')) {
      const text = await read(request);
      const call: ApiCall = {
        method: request.method ?? 'GET',
        path: url.slice('/api/v1'.length),
        body: text ? JSON.parse(text) : undefined,
        csrf: request.headers['x-csrf-token'] as string | undefined,
      };
      calls.push(call);
      // The test answers first, so it can also break the session; otherwise the owner above is signed in.
      const answer = api(call) ?? session(call.path);
      response.writeHead(answer ? (answer.status ?? 200) : 404, {
        'content-type': 'application/json',
      });
      response.end(JSON.stringify(answer ? answer.body : { message: 'Not found' }));
      return;
    }
    let file = join(dist, url.split('?')[0]!);
    if (!file.startsWith(dist) || !existsSync(file) || statSync(file).isDirectory())
      file = join(dist, 'index.html');
    response.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
    response.end(readFileSync(file));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
    calls,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

export async function launch(executablePath: string) {
  const puppeteer = (await import('puppeteer-core')).default;
  return puppeteer.launch({
    executablePath,
    headless: true,
    args: ['--no-first-run', '--disable-gpu'],
  });
}
