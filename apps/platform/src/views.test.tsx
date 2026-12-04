import assert from 'node:assert/strict';
import test from 'node:test';
import { renderToStaticMarkup } from 'react-dom/server';
import { RecoveryCodes, SignIn } from './auth';
import { PanelForm, TemporaryPassword } from './manage';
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

test('a temporary password is shown with how long it lasts', () => {
  const html = renderToStaticMarkup(
    <TemporaryPassword
      issued={{ temporaryPassword: 'Synthetic-Pass-123', expiresAt: '2027-01-01T00:00:00Z' }}
      onDone={() => {}}
    />,
  );
  assert.match(html, /Synthetic-Pass-123/);
  assert.match(html, /Shown once/);
  assert.match(html, /one sign-in, before/);
});

test('a confirmation requires its fields and always offers a way out', () => {
  const html = renderToStaticMarkup(
    <PanelForm
      title="Suspend"
      fields={[{ name: 'reason', label: 'Reason', required: true }]}
      submitLabel="Suspend hostel"
      busy={false}
      onSubmit={() => {}}
      onCancel={() => {}}
    />,
  );
  assert.match(html, /<input[^>]*required=""/);
  assert.match(html, />Cancel</);
});
