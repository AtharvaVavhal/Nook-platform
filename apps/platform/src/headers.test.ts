import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

interface Rule {
  source: string;
  headers: { key: string; value: string }[];
}
const config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8')) as {
  headers: Rule[];
  rewrites?: unknown;
  redirects?: unknown;
};
const everywhere = Object.fromEntries(
  config.headers.find((rule) => rule.source === '/(.*)')!.headers.map((h) => [h.key, h.value]),
);

test('the admin app is served with a strict Content-Security-Policy', () => {
  const policy = Object.fromEntries(
    everywhere['Content-Security-Policy']!.split(';').map((part) => {
      const [name, ...values] = part.trim().split(/\s+/);
      return [name, values.join(' ')];
    }),
  );
  assert.equal(policy['default-src'], "'none'");
  assert.equal(policy['script-src'], "'self'");
  assert.equal(policy['style-src'], "'self'");
  assert.equal(policy['connect-src'], 'https://api.trynook.in'); // the one API, nothing else
  assert.equal(policy['frame-ancestors'], "'none'");
  assert.equal(policy['form-action'], "'none'");
  assert.equal(policy['base-uri'], "'none'");
  assert.equal(policy['object-src'], "'none'");
  assert.ok('upgrade-insecure-requests' in policy);
  assert.doesNotMatch(everywhere['Content-Security-Policy']!, /unsafe-|\*|http:/);
});

test('framing, sniffing, referrers, indexing and transport are locked down', () => {
  assert.equal(everywhere['X-Frame-Options'], 'DENY');
  assert.equal(everywhere['X-Content-Type-Options'], 'nosniff');
  assert.equal(everywhere['Referrer-Policy'], 'no-referrer');
  assert.equal(everywhere['Cross-Origin-Opener-Policy'], 'same-origin');
  assert.match(everywhere['X-Robots-Tag']!, /noindex/);
  const maxAge = Number(/max-age=(\d+)/.exec(everywhere['Strict-Transport-Security']!)?.[1]);
  assert.ok(maxAge >= 31536000, 'HSTS lasts at least a year');
  for (const feature of ['camera', 'microphone', 'geolocation', 'payment'])
    assert.match(everywhere['Permissions-Policy']!, new RegExp(`${feature}=\\(\\)`));
});

test('only hashed assets are cached; the page itself is always revalidated; nothing is proxied or redirected', () => {
  const cache = (source: string) =>
    config.headers
      .find((rule) => rule.source === source)
      ?.headers.find((h) => h.key === 'Cache-Control')?.value;
  assert.match(cache('/assets/(.*)')!, /immutable/);
  assert.equal(cache('/'), 'no-cache');
  assert.equal(cache('/index.html'), 'no-cache');
  assert.equal(config.rewrites, undefined);
  assert.equal(config.redirects, undefined);
});
