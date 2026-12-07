import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import { processPhoto, sniffImageType } from '../src/resident-self/photo.processor.js';

const noise = (w: number, h: number) => {
  const raw = Buffer.alloc(w * h * 3);
  let x = 12345;
  for (let i = 0; i < raw.length; i++) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    raw[i] = x >> 16;
  }
  return sharp(raw, { raw: { width: w, height: h, channels: 3 } });
};
const code = async (p: Promise<unknown>) =>
  p.then(
    () => 'accepted',
    (e: { response: { code: string } }) => e.response.code,
  );

test('re-encodes to at most 512px under 150 KB, applies camera rotation and strips every metadata block', async () => {
  const src = await noise(2400, 1600)
    .jpeg({ quality: 92 })
    .withMetadata({
      orientation: 6,
      exif: {
        IFD0: { Copyright: 'secret', Artist: 'someone' },
        IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '18/1 31/1 0/1' },
      },
    })
    .toBuffer();
  assert.ok((await sharp(src).metadata()).exif, 'fixture really has EXIF');
  const out = await processPhoto(src);
  const meta = await sharp(out.image).metadata();
  assert.equal(meta.format, 'jpeg');
  assert.ok(out.width <= 512 && out.height <= 512);
  assert.ok(out.height > out.width, 'portrait after applying orientation 6');
  assert.ok(out.image.length <= 150 * 1024);
  assert.equal(meta.exif, undefined);
  assert.equal(meta.icc, undefined);
  assert.equal(out.image.includes(Buffer.from('secret')), false);
  assert.ok(out.thumb.length < 20 * 1024);
});

test('accepts PNG with transparency and WebP', async () => {
  const png = await sharp({
    create: { width: 300, height: 300, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0.2 } },
  })
    .png()
    .toBuffer();
  assert.equal(sniffImageType(png), 'png');
  assert.equal(await code(processPhoto(png)), 'accepted');
  const webp = await noise(400, 400).webp().toBuffer();
  assert.equal(sniffImageType(webp), 'webp');
  assert.equal(await code(processPhoto(webp)), 'accepted');
});

test('rejects by content, not by name or header: GIF, PDF, text, truncated and disguised files', async () => {
  const jpeg = await noise(200, 200).jpeg().toBuffer();
  assert.equal(
    await code(processPhoto(Buffer.from('GIF89a\u0001\u0000\u0001\u0000'))),
    'PHOTO_TYPE_UNSUPPORTED',
  );
  assert.equal(await code(processPhoto(Buffer.from('%PDF-1.7 hello'))), 'PHOTO_TYPE_UNSUPPORTED');
  assert.equal(
    await code(processPhoto(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))),
    'PHOTO_TYPE_UNSUPPORTED',
  );
  assert.equal(await code(processPhoto(jpeg.subarray(0, 120))), 'PHOTO_CORRUPT');
  assert.equal(
    await code(
      processPhoto(
        Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from('<script>alert(1)</script>')]),
      ),
    ),
    'PHOTO_CORRUPT',
  );
  assert.equal(await code(processPhoto(Buffer.alloc(0))), 'PHOTO_EMPTY');
  assert.equal(
    await code(processPhoto(Buffer.concat([jpeg, Buffer.alloc(5 * 1024 * 1024)]))),
    'PHOTO_TOO_LARGE',
  );
});
