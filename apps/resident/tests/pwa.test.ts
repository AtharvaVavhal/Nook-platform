// PWA install support: the production build must ship a valid manifest and the icons it names, the HTML must link them for Android
// and iOS, and nothing in the build may add a cache, a service worker or offline sign-in (the portal shows personal and financial
// data, so installing it must never put any of that into a cache).
import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import test, { before } from 'node:test';
import { APP_ROOT, buildProduction } from './helpers/browser.js';

let dist = '';
before(() => {
  dist = buildProduction();
});

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

interface Png {
  width: number;
  height: number;
  /** PNG colour type: 2 = RGB (no alpha channel), 6 = RGBA. */
  colorType: number;
}
function png(path: string): Png {
  const data = readFileSync(path);
  assert.equal(data.subarray(0, 8).toString('hex'), '89504e470d0a1a0a', `${path} is a PNG`);
  assert.equal(data.subarray(12, 16).toString('ascii'), 'IHDR');
  return { width: data.readUInt32BE(16), height: data.readUInt32BE(20), colorType: data[25]! };
}

interface Manifest {
  id?: string;
  name: string;
  short_name: string;
  start_url: string;
  scope: string;
  display: string;
  theme_color: string;
  background_color: string;
  icons: Array<{ src: string; sizes: string; type: string; purpose?: string }>;
  [key: string]: unknown;
}
const manifest = (): Manifest =>
  JSON.parse(readFileSync(join(dist, 'manifest.webmanifest'), 'utf8')) as Manifest;
const html = () => readFileSync(join(dist, 'index.html'), 'utf8');
const metaContent = (name: string) =>
  new RegExp(`<meta\\s+name="${name}"\\s+content="([^"]*)"`).exec(html())?.[1];
const onDisk = (url: string) => join(dist, url.replace(/^\//, ''));

test('pwa: the production build ships the manifest and every icon it names', () => {
  assert.ok(existsSync(join(dist, 'manifest.webmanifest')), 'manifest.webmanifest is in the build');
  for (const icon of manifest().icons)
    assert.ok(existsSync(onDisk(icon.src)), `${icon.src} is in the build`);
  assert.ok(
    existsSync(join(dist, 'icons/apple-touch-icon.png')),
    'the Apple touch icon is in the build',
  );
});

test('pwa: the manifest names the app Nook and runs it standalone, in scope, from the site root', () => {
  const m = manifest();
  assert.equal(m.name, 'Nook');
  assert.equal(m.short_name, 'Nook');
  assert.equal(m.display, 'standalone');
  assert.equal(m.start_url, '/');
  assert.equal(m.scope, '/');
  assert.ok(m.start_url.startsWith(m.scope), 'the start URL is inside the scope');
  assert.doesNotMatch(m.start_url, /[?#]/, 'the start URL carries no query or fragment');
  assert.equal(m.id, '/');
});

test('pwa: colours are the app’s own (theme colour matches the page’s theme-color)', () => {
  const m = manifest();
  assert.match(m.theme_color, /^#[0-9a-f]{6}$/i);
  assert.match(m.background_color, /^#[0-9a-f]{6}$/i);
  assert.equal(m.theme_color.toLowerCase(), (metaContent('theme-color') ?? '').toLowerCase());
  const tokens = readFileSync(join(APP_ROOT, 'src/styles/tokens.css'), 'utf8');
  const background = /--color-background:\s*(#[0-9a-f]{6})/i.exec(tokens)?.[1];
  assert.equal(m.background_color.toLowerCase(), background?.toLowerCase());
});

test('pwa: the icons meet the Android install criteria and are real, correctly sized PNGs', () => {
  const m = manifest();
  const sized = (purpose: string, size: number) =>
    m.icons.find(
      (i) =>
        (i.purpose ?? 'any') === purpose && i.sizes === `${size}x${size}` && i.type === 'image/png',
    );
  assert.ok(sized('any', 192), 'a 192px any icon');
  assert.ok(sized('any', 512), 'a 512px any icon');
  assert.ok(sized('maskable', 512), 'a 512px maskable icon');
  for (const icon of m.icons) {
    const [w, h] = icon.sizes.split('x').map(Number);
    const actual = png(onDisk(icon.src));
    assert.deepEqual([actual.width, actual.height], [w, h], `${icon.src} really is ${icon.sizes}`);
  }
  // The maskable icon fills its square (no transparent corners for the platform to turn black).
  assert.equal(
    png(onDisk(sized('maskable', 512)!.src)).colorType,
    2,
    'the maskable icon has no alpha channel',
  );
});

test('pwa: index.html links the manifest and the Apple touch icon, and the Apple icon is opaque', () => {
  const page = html();
  assert.match(page, /<link rel="manifest" href="\/manifest\.webmanifest"\s*\/?>/);
  assert.match(page, /<link rel="apple-touch-icon" href="\/icons\/apple-touch-icon\.png"\s*\/?>/);
  const apple = png(join(dist, 'icons/apple-touch-icon.png'));
  assert.deepEqual([apple.width, apple.height], [180, 180]);
  assert.equal(apple.colorType, 2, 'iOS fills transparency with black, so the touch icon has none');
  assert.equal(metaContent('apple-mobile-web-app-capable'), 'yes');
  assert.equal(metaContent('mobile-web-app-capable'), 'yes');
  assert.equal(metaContent('apple-mobile-web-app-title'), 'Nook');
  assert.ok(metaContent('apple-mobile-web-app-status-bar-style'));
  assert.match(
    metaContent('viewport') ?? '',
    /viewport-fit=cover/,
    'safe-area insets still apply when installed',
  );
});

test('pwa security: no service worker, no cache and no offline layer is shipped or registered', () => {
  const all = files(dist);
  assert.deepEqual(
    all.filter((f) =>
      /(^|\/)(sw|service-?worker|workbox[^/]*|registerSW)[^/]*\.(js|mjs|ts)$/i.test(f),
    ),
    [],
    'no service-worker or workbox file in the build',
  );
  const bundles = all.filter((f) => /\.(js|css|html)$/.test(f));
  const offenders = bundles.filter((f) =>
    /serviceWorker|caches\.(open|match|put)|CacheStorage|workbox|navigator\.storage/.test(
      readFileSync(f, 'utf8'),
    ),
  );
  assert.deepEqual(offenders, [], 'no bundle registers a service worker or touches the Cache API');
  // Real code only: comments may say "never localStorage", and the existing tests assert that very thing.
  const code = (f: string) =>
    readFileSync(f, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
  const source = files(join(APP_ROOT, 'src')).filter(
    (f) => /\.(ts|tsx)$/.test(f) && !/\.test\.ts$/.test(f),
  );
  assert.ok(source.length > 20, 'the app source was found');
  assert.deepEqual(
    source.filter((f) =>
      /navigator\.serviceWorker|\bcaches\.|\bindexedDB\b|\b(local|session)Storage\b/.test(code(f)),
    ),
    [],
    'the app source stores nothing on the device',
  );
});

test('pwa security: the manifest adds no entry points, handlers or store links', () => {
  const m = manifest();
  for (const key of [
    'share_target',
    'shortcuts',
    'file_handlers',
    'protocol_handlers',
    'related_applications',
    'prefer_related_applications',
    'launch_handler',
    'screenshots',
  ])
    assert.equal(key in m, false, `the manifest has no ${key}`);
});

test('pwa: the production CSP still lets the manifest load and stays strict', () => {
  const config = JSON.parse(readFileSync(join(APP_ROOT, 'vercel.json'), 'utf8')) as {
    headers: Array<{ source: string; headers: Array<{ key: string; value: string }> }>;
  };
  const csp =
    config.headers
      .find((r) => r.source === '/(.*)')
      ?.headers.find((h) => h.key === 'Content-Security-Policy')?.value ?? '';
  assert.match(csp, /(^|;)\s*manifest-src 'self'(;|$)/, "manifest-src 'self' is present");
  assert.match(csp, /img-src 'self' data:/, 'the icons load from the same origin');
  assert.match(csp, /default-src 'none'/);
});
