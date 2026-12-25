import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fieldLabel } from './issueMessages.js';

const css = readFileSync(new URL('./onboarding.css', import.meta.url), 'utf8');
const auth = readFileSync(new URL('../../styles/auth.css', import.meta.url), 'utf8');
const tokens = readFileSync(new URL('../../styles/tokens.css', import.meta.url), 'utf8');

const channel = (v: number) => {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const lum = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return (
    0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255)
  );
};
const ratio = (a: string, b: string) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};
const token = (name: string) => new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`).exec(tokens)![1]!;

test('colours the redesign adds on the navy header and hero keep AA contrast (4.5:1 for text)', () => {
  const navy = token('--color-brand-primary');
  for (const [name, colour] of [
    ['step text', '#cfc6f5'],
    ['saved chip', '#9be3c3'],
    ['not-saved chip', '#ffd29a'],
    ['welcome label', '#bfb3f5'],
    ['welcome body', '#dcd5f7'],
    ['white', '#ffffff'],
  ] as const)
    assert.ok(
      ratio(colour, navy) >= 4.5,
      `${name} ${colour} on navy = ${ratio(colour, navy).toFixed(2)}`,
    );
});

test('non-text parts meet 3:1: the switch track, the filled progress and the sign-in control borders', () => {
  assert.ok(ratio('#6f6890', '#ffffff') >= 3, 'switch track on white');
  assert.ok(ratio('#ffffff', '#6f6890') >= 3, 'switch thumb on its track');
  assert.ok(ratio('#a898ff', token('--color-brand-primary')) >= 3, 'progress on navy');
  assert.ok(ratio(token('--color-border-strong'), '#ffffff') >= 3, 'input border on white');
  for (const used of ['#cfc6f5', '#9be3c3', '#ffd29a', '#bfb3f5', '#dcd5f7', '#a898ff', '#6f6890'])
    assert.ok(
      css.includes(used) || auth.includes(used),
      `${used} is still the colour in the stylesheet`,
    );
});

test('the stylesheet honours reduced motion and keeps text in rem so zoom and text size apply', () => {
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)[\s\S]*rp-ob-done__ring/);
  assert.match(auth, /@media \(prefers-reduced-motion: reduce\)/);
  assert.equal(/font-size:\s*\d+(\.\d+)?px/.test(css), false, 'no px font sizes in onboarding.css');
  assert.equal(/font-size:\s*\d+(\.\d+)?px/.test(auth), false, 'no px font sizes in auth.css');
  assert.match(css, /min-height:\s*52px/, 'inputs and the primary action are 52px');
});

test('error chips are named in plain words, never raw field paths', () => {
  assert.equal(fieldLabel('city'), 'City');
  assert.equal(fieldLabel('pinCode'), 'PIN code');
  assert.equal(fieldLabel('guardian.phone'), 'Guardian mobile');
  assert.equal(fieldLabel('emergency.phone'), 'Emergency mobile');
  assert.equal(fieldLabel('somethingUnknown'), 'This field');
});
