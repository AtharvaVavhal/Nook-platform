#!/usr/bin/env node
// Renders the resident portal's install icons from the existing Nook brand SVGs, with the same Chrome the browser tests use.
//
//   node scripts/qa/generate-resident-icons.mjs
//
// Sources (apps/resident/public/brand): nook-favicon.svg (rounded corners, the "any" icons) and nook-app-icon-maskable.svg (full bleed,
// the mark kept inside the 80% safe zone, used for the maskable and Apple touch icons, which the platform masks or rounds itself).
// Output (apps/resident/public/icons) is committed; re-run only if the brand art changes.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const brand = join(root, 'apps/resident/public/brand');
const out = join(root, 'apps/resident/public/icons');

const CHROME = [
  process.env.CHROME_PATH,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].find((candidate) => candidate && existsSync(candidate));
if (!CHROME)
  throw new Error('No Chrome found. Set CHROME_PATH to a Chrome or Chromium executable.');

const ICONS = [
  { file: 'icon-192.png', size: 192, source: 'nook-favicon.svg' },
  { file: 'icon-512.png', size: 512, source: 'nook-favicon.svg' },
  { file: 'icon-maskable-512.png', size: 512, source: 'nook-app-icon-maskable.svg' },
  { file: 'apple-touch-icon.png', size: 180, source: 'nook-app-icon-maskable.svg' },
];

mkdirSync(out, { recursive: true });
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-first-run', '--disable-gpu'],
});
try {
  for (const { file, size, source } of ICONS) {
    const svg = readFileSync(join(brand, source), 'utf8');
    const page = await browser.newPage();
    await page.setViewport({ width: size, height: size, deviceScaleFactor: 1 });
    await page.setContent(
      `<!doctype html><html><body style="margin:0;background:transparent"><img alt="" width="${size}" height="${size}" style="display:block" src="data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}"></body></html>`,
    );
    // evaluated in the page; written as a string so this Node script needs no browser globals
    await page.evaluate('Promise.all([...document.images].map((img) => img.decode()))');
    const png = await page.screenshot({ type: 'png', omitBackground: true });
    writeFileSync(join(out, file), png);
    console.log(`${file}: ${size}x${size} from ${source} (${png.length} bytes)`);
    await page.close();
  }
} finally {
  await browser.close();
}
