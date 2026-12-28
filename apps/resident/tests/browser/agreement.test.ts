import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildProduction, findChrome, launch } from '../helpers/browser.js';
import { startFakeApi } from '../helpers/fake-api.js';

// Synthetic data only. Reading, accepting with a typed name, and the accepted state, on a phone and on a desktop.
test('resident reads and accepts an agreement on mobile and desktop', async () => {
  const chrome = findChrome();
  assert.ok(chrome, 'Chrome required for release verification');
  const api = await startFakeApi(buildProduction());
  const browser = await launch(chrome);
  try {
    for (const width of [390, 1440]) {
      api.agreement.status = 'ISSUED';
      api.agreement.acceptedAt = null;
      api.agreement.acceptedName = null;
      api.agreement.accepts.length = 0;
      const page = await browser.newPage();
      await page.setViewport({ width, height: 850 });
      await page.setCookie({ name: 'nook_resident_session', value: 'fake', url: api.url });
      await page.setCookie({ name: 'nook_resident_csrf', value: 'fake-csrf', url: api.url });
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      const noOverflow = async () =>
        assert.equal(
          await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
          false,
          `horizontal overflow at ${width}`,
        );
      const text = () => page.$eval('body', (el) => el.textContent ?? '');

      await page.goto(`${api.url}/#/`, { waitUntil: 'networkidle0' });
      assert.match(await text(), /Needs your attention/);
      assert.match(await text(), /Read and accept your stay agreement/);
      await noOverflow();

      await page.goto(`${api.url}/#/agreement`, { waitUntil: 'networkidle0' });
      assert.match(await text(), /Hostel stay agreement, version 1/);
      await noOverflow();
      await page.click('a[href^="#/agreement/"]');
      await page.waitForSelector('#agreement-name');
      const body = await text();
      assert.match(body, /Asha Patil/);
      assert.match(body, /8,500\.00/);
      assert.match(body, /17,000\.00/);
      assert.match(body, /Tell the hostel in advance before you leave\./);
      assert.match(body, /not an Aadhaar eSign/);
      await noOverflow();

      const submit = 'button[type="submit"]';
      const disabled = () => page.$eval(submit, (b) => (b as HTMLButtonElement).disabled);
      assert.equal(await disabled(), true);
      await page.type('#agreement-name', 'Someone Else');
      await page.click('input[type="checkbox"]');
      assert.equal(await disabled(), true, 'a wrong name cannot be submitted');
      await page.$eval('#agreement-name', (el) => ((el as HTMLInputElement).value = ''));
      await page.type('#agreement-name', 'asha  patil');
      assert.equal(await disabled(), false);
      await page.click(submit);
      await page.waitForFunction(() =>
        document.body.textContent?.includes('You accepted this agreement'),
      );
      assert.equal(api.agreement.status, 'ACCEPTED');
      assert.equal(api.agreement.accepts.length, 1);
      assert.deepEqual(api.agreement.accepts[0], { typedName: 'asha  patil', confirm: true });
      assert.equal(await page.$('#agreement-name'), null, 'the form is gone once accepted');
      await noOverflow();
      const dir = join(tmpdir(), 'nook-agreement-ui');
      mkdirSync(dir, { recursive: true });
      await page.screenshot({ path: join(dir, `resident-agreement-${width}.png`), fullPage: true });
      assert.deepEqual(errors, []);
      await page.close();
    }
  } finally {
    await browser.close();
    await api.close();
  }
});
