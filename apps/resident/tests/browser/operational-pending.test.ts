import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildProduction, findChrome, launch } from '../helpers/browser.js';
import { startFakeApi } from '../helpers/fake-api.js';
test('pending financial UI communicates unknown amounts without a paid-up or zero-balance claim', async () => {
  const chrome = findChrome();
  assert.ok(chrome, 'Chrome required for release verification');
  const api = await startFakeApi(buildProduction());
  api.behavior.financialPending = true;
  const browser = await launch(chrome);
  try {
    for (const width of [390, 1440]) {
      const page = await browser.newPage();
      await page.setViewport({ width, height: 850 });
      await page.setCookie({ name: 'nook_resident_session', value: 'fake', url: api.url });
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(String(e)));
      await page.goto(api.url + '/#/rent', { waitUntil: 'networkidle0' });
      const text = await page.$eval('body', (el) => el.textContent ?? '');
      assert.match(text, /Financial setup pending/);
      assert.doesNotMatch(text, /Nothing due|Paid up|₹\s*0(?:\.00)?/i);
      assert.equal(
        await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),
        false,
      );
      assert.deepEqual(errors, []);
      const screenshotDir = join(tmpdir(), 'nook-operational-ui');
      mkdirSync(screenshotDir, { recursive: true });
      await page.screenshot({
        path: join(screenshotDir, `resident-pending-${width}.png`),
        fullPage: true,
      });
      await page.close();
    }
  } finally {
    await browser.close();
    await api.close();
  }
});
