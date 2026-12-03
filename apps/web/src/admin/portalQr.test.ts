import assert from 'node:assert/strict';
import test from 'node:test';
import { PNG_SIZE, QUIET_ZONE, fileStem, pngLayout, portalUrl, qrModules, qrSvg } from './portalQr';

const ID = '0123456789ab';

test('the permanent portal link is exactly the agreed format', () => {
  assert.equal(portalUrl(ID), `https://resident.trynook.in/?hostel=${ID}`);
  for (const bad of ['', 'ABC', `${ID}0`, `${ID}&x=1`]) assert.throws(() => portalUrl(bad));
});

test('the SVG keeps a four-module quiet zone and the PNG uses whole pixels inside it', () => {
  const modules = qrModules(portalUrl(ID));
  const side = modules.length + QUIET_ZONE * 2;
  const svg = qrSvg(modules);
  assert.match(svg, new RegExp(`viewBox="0 0 ${side} ${side}"`));
  const points = [...svg.matchAll(/M(\d+) (\d+)h1/g)].flatMap((m) => [Number(m[1]), Number(m[2])]);
  assert.ok(Math.min(...points) >= QUIET_ZONE);
  assert.ok(Math.max(...points) < side - QUIET_ZONE);
  const { scale, offset } = pngLayout(modules.length);
  assert.ok(Number.isInteger(scale) && offset >= scale * QUIET_ZONE);
  assert.ok(PNG_SIZE - offset - scale * modules.length >= scale * QUIET_ZONE);
});

test('download names are safe', () => {
  assert.equal(fileStem('Nalanda Girls PG'), 'nook-resident-portal-qr-nalanda-girls-pg');
  assert.equal(fileStem('../'), 'nook-resident-portal-qr');
});
