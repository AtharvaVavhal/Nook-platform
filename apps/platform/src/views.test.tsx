import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { RecoveryCodes, SignIn } from './auth';
import { NotBuilt } from './pages';

test('unfinished sections say so and show no figures', () => {
  const html = renderToStaticMarkup(<NotBuilt title="Hostels" phase={2} items={['Create']} />);
  assert.match(html, /NOT BUILT YET · PHASE 2/);
  assert.doesNotMatch(html.replace(/<[^>]+>/g, ' ').replace('PHASE 2', ''), /\d/);
  assert.doesNotMatch(html, /<table|<button|<input/);
});

test('sign-in asks password managers for the right things and masks the password', () => {
  const html = renderToStaticMarkup(<SignIn onPassword={() => {}} />);
  assert.match(html, /type="email"[^>]*autoComplete="username"/i);
  assert.match(html, /type="password"[^>]*autoComplete="current-password"/i);
});

test('recovery codes cannot be dismissed before the administrator says they are saved', () => {
  const html = renderToStaticMarkup(
    <RecoveryCodes codes={['aaaa-bbbb-cccc-dddd']} onDone={() => {}} />,
  );
  assert.match(html, /aaaa-bbbb-cccc-dddd/);
  assert.match(html, /<button[^>]*disabled=""[^>]*>Continue/);
});
