import { BadRequestException } from '@nestjs/common';
import { MAX_IMAGE_BYTES } from './ai-artifact-images';

/** In step with files/attachedImage.ts in the web app: the longest side, tried from the first. */
const SIDES = [2000, 1400, 1000];
const FORMATS = ['png', 'jpeg', 'webp'];
/** A phone picture has up to 50 million pixels. A small file can claim far more and fill the memory. */
const MAX_PIXELS = 50_000_000;

let last: Promise<unknown> = Promise.resolve();

/**
 * The picture as the browser would send it: upright, small enough, and drawn anew, so where and when it was
 * taken is gone. One at a time, because an opened picture is many times its file size.
 */
export function shrunkImage(file: Buffer): Promise<Buffer> {
  const done = last.then(() => shrink(file));
  last = done.catch(() => undefined);
  return done;
}

async function shrink(file: Buffer): Promise<Buffer> {
  // Loaded here, so a server that cannot run it still starts and only refuses pictures.
  const { default: sharp } = await import('sharp');
  try {
    const { format } = await sharp(file, { limitInputPixels: MAX_PIXELS }).metadata();
    if (!FORMATS.includes(format)) throw new Error(`unsupported format ${format}`);
    for (const side of SIDES) {
      const small = await sharp(file, { limitInputPixels: MAX_PIXELS })
        .rotate()
        .resize({ width: side, height: side, fit: 'inside', withoutEnlargement: true })
        .webp({ quality: 85 })
        .toBuffer();
      if (small.length <= MAX_IMAGE_BYTES) return small;
    }
  } catch {
    // What the library says names its own functions, which helps nobody who sent a file.
  }
  throw new BadRequestException(
    'This file cannot be used. Send one PNG, JPEG or WebP picture of at most 50 megapixels.',
  );
}
