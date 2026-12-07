import { BadRequestException } from '@nestjs/common';
import sharp from 'sharp';

export const MAX_INCOMING_BYTES = 5 * 1024 * 1024;
export const MAX_DIMENSION = 512;
export const TARGET_BYTES = 150 * 1024;
const THUMB = 96;
const MAX_PIXELS = 40_000_000;

export interface ProcessedPhoto {
  image: Buffer;
  thumb: Buffer;
  width: number;
  height: number;
}

const reject = (code: string) => new BadRequestException({ code });

/** The real type from the first bytes. The extension and the Content-Type header are never trusted. */
export function sniffImageType(b: Buffer): 'jpeg' | 'png' | 'webp' | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  if (
    b.length >= 8 &&
    b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  )
    return 'png';
  if (
    b.length >= 12 &&
    b.toString('latin1', 0, 4) === 'RIFF' &&
    b.toString('latin1', 8, 12) === 'WEBP'
  )
    return 'webp';
  return null;
}

/**
 * Validates and re-encodes an uploaded photograph: decodes it fully (so a corrupt or disguised file fails), applies the camera
 * orientation, resizes to at most 512x512, and writes a fresh JPEG with no metadata at all (EXIF, GPS and ICC are dropped).
 */
export async function processPhoto(input: Buffer): Promise<ProcessedPhoto> {
  if (input.length === 0) throw reject('PHOTO_EMPTY');
  if (input.length > MAX_INCOMING_BYTES) throw reject('PHOTO_TOO_LARGE');
  if (!sniffImageType(input)) throw reject('PHOTO_TYPE_UNSUPPORTED');
  try {
    const base = () => sharp(input, { limitInputPixels: MAX_PIXELS, failOn: 'error' });
    const meta = await base().metadata();
    if (!meta.width || !meta.height) throw new Error('no dimensions');
    let side = MAX_DIMENSION;
    let image: Buffer | null = null;
    let width = 0;
    let height = 0;
    for (const quality of [82, 74, 66, 58, 50, 42]) {
      const out = await base()
        .rotate()
        .resize(side, side, { fit: 'inside', withoutEnlargement: true })
        .flatten({ background: '#ffffff' })
        .jpeg({ quality, mozjpeg: true })
        .toBuffer({ resolveWithObject: true });
      image = out.data;
      width = out.info.width;
      height = out.info.height;
      if (image.length <= TARGET_BYTES) break;
      if (quality === 50) side = 384;
    }
    if (!image || image.length > TARGET_BYTES * 2) throw reject('PHOTO_UNPROCESSABLE');
    const thumb = await sharp(image)
      .resize(THUMB, THUMB, { fit: 'cover' })
      .jpeg({ quality: 70 })
      .toBuffer();
    return { image, thumb, width, height };
  } catch (error) {
    if (error instanceof BadRequestException) throw error;
    throw reject('PHOTO_CORRUPT');
  }
}
