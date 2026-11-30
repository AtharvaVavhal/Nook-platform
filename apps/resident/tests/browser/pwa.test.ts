// Android install support, checked by real Chrome against the production build served with the production security headers
// (vercel.json): Chrome parses the manifest, applies the install criteria, and the app registers nothing that could cache data.
import assert from 'node:assert/strict';
import http from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import test, { after, before } from 'node:test';
import type { Browser } from 'puppeteer-core';
import { APP_ROOT, buildProduction, findChrome, launch } from '../helpers/browser.js';

const chrome = findChrome();
if (!chrome && process.env.CI) throw new Error('Chrome is required in CI');
const skip = chrome ? false : 'Chrome unavailable; no browser assertions executed';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json',
};
const productionHeaders = (
  JSON.parse(readFileSync(join(APP_ROOT, 'vercel.json'), 'utf8')) as {
    headers: Array<{ source: string; headers: Array<{ key: string; value: string }> }>;
  }
).headers.find((r) => r.source === '/(.*)')!.headers;

/** Serves a built portal with the production response headers. Loopback is plain http, so only HSTS and the https upgrade are dropped. */
function serve(dist: string, transformHtml?: (html: string) => string) {
  const server = http.createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname);
    let file = join(dist, path);
    if (!existsSync(file) || statSync(file).isDirectory()) file = join(dist, 'index.html');
    for (const { key, value } of productionHeaders) {
      if (key === 'Strict-Transport-Security') continue;
      res.setHeader(
        key,
        key === 'Content-Security-Policy'
          ? value.replace('upgrade-insecure-requests', '').replace(/;\s*;/g, ';')
          : value,
      );
    }
    res.setHeader('Content-Type', TYPES[extname(file)] ?? 'application/octet-stream');
    const body = readFileSync(file);
    res.end(
      transformHtml && file.endsWith('index.html') ? transformHtml(body.toString('utf8')) : body,
    );
  });
  return new Promise<{ url: string; close: () => Promise<void> }>((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({
        url: `http://127.0.0.1:${(server.address() as { port: number }).port}`,
        close: () => new Promise<void>((done) => server.close(() => done())),
      }),
    ),
  );
}

let browser: Browser;
let site: Awaited<ReturnType<typeof serve>>;
let withoutManifest: Awaited<ReturnType<typeof serve>>;
before(async () => {
  if (!chrome) return;
  const dist = buildProduction();
  site = await serve(dist);
  withoutManifest = await serve(dist, (html) => html.replace(/<link rel="manifest"[^>]*>/, ''));
  browser = await launch(chrome);
});
after(async () => {
  await browser?.close();
  await site?.close();
  await withoutManifest?.close();
});

async function inspect(url: string) {
  const page = await browser.newPage();
  await page.setViewport({
    width: 390,
    height: 800,
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  await page.goto(`${url}/`, { waitUntil: 'networkidle0' });
  const cdp = await page.createCDPSession();
  await cdp.send('Page.enable');
  const app = await cdp.send('Page.getAppManifest');
  const install = await cdp.send('Page.getInstallabilityErrors');
  return { page, app, installErrors: install.installabilityErrors.map((e) => e.errorId) };
}

test(
  'android: Chrome parses the manifest under the production headers with no errors',
  { skip },
  async () => {
    const { page, app } = await inspect(site.url);
    try {
      assert.equal(app.url, `${site.url}/manifest.webmanifest`);
      assert.deepEqual(
        app.errors.map((e) => e.message),
        [],
      );
      const m = JSON.parse(app.data ?? '{}') as Record<string, unknown>;
      assert.equal(m.name, 'Nook');
      assert.equal(m.short_name, 'Nook');
      assert.equal(m.display, 'standalone');
      assert.equal(m.start_url, '/');
      assert.equal(m.scope, '/');
    } finally {
      await page.close();
    }
  },
);

test(
  'android: Chrome reports the app installable (no installability errors)',
  { skip },
  async () => {
    const { page, installErrors } = await inspect(site.url);
    try {
      assert.deepEqual(installErrors, []);
    } finally {
      await page.close();
    }
  },
);

test(
  'android: the install check is not vacuous (without the manifest link Chrome refuses)',
  { skip },
  async () => {
    const { page, installErrors } = await inspect(withoutManifest.url);
    try {
      assert.ok(installErrors.length > 0, 'Chrome reports problems when the manifest is missing');
      assert.ok(
        installErrors.includes('no-manifest'),
        `expected no-manifest, got ${installErrors.join(', ')}`,
      );
    } finally {
      await page.close();
    }
  },
);

test(
  'security: installing adds no service worker and no cache storage, even after using the app',
  { skip },
  async () => {
    const page = await browser.newPage();
    try {
      await page.setViewport({ width: 390, height: 800 });
      for (const hash of ['#/', '#/rent', '#/payments', '#/profile'])
        await page.goto(`${site.url}/${hash}`, { waitUntil: 'networkidle0' });
      const state = await page.evaluate(async () => ({
        workers: (await navigator.serviceWorker.getRegistrations()).length,
        controlled: navigator.serviceWorker.controller !== null,
        caches: await caches.keys(),
      }));
      assert.deepEqual(state, { workers: 0, controlled: false, caches: [] });
    } finally {
      await page.close();
    }
  },
);

test(
  'ios: the touch icon and web-app tags are what Add to Home Screen reads',
  { skip },
  async () => {
    const page = await browser.newPage();
    try {
      await page.goto(`${site.url}/`, { waitUntil: 'networkidle0' });
      const tags = await page.evaluate(() => ({
        touchIcon: document.querySelector<HTMLLinkElement>('link[rel="apple-touch-icon"]')?.href,
        capable: document
          .querySelector('meta[name="apple-mobile-web-app-capable"]')
          ?.getAttribute('content'),
        title: document
          .querySelector('meta[name="apple-mobile-web-app-title"]')
          ?.getAttribute('content'),
      }));
      assert.equal(tags.touchIcon, `${site.url}/icons/apple-touch-icon.png`);
      assert.equal(tags.capable, 'yes');
      assert.equal(tags.title, 'Nook');
      // the icon loads under the production CSP (img-src 'self') and decodes at 180x180
      const size = await page.evaluate(async (src) => {
        const img = new Image();
        img.src = src;
        await img.decode();
        return [img.naturalWidth, img.naturalHeight];
      }, tags.touchIcon!);
      assert.deepEqual(size, [180, 180]);
    } finally {
      await page.close();
    }
  },
);
