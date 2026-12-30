import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { imageBytes, isImage, MAX_IMAGE_BYTES, pastedImages, readAttachedImage, sentImage } from './attachedImage';
import { readAttachedFile } from './attachedFile';

/** jsdom draws nothing: each canvas gives a blob of the size asked for by the test. */
let sizeOf: (type: string, width: number) => number;
let drawn: { type: string; width: number; height: number }[];
const picture = { width: 4000, height: 1000, close: vi.fn() };
const photo = (name = '사진.png') => new File(['x'], name, { type: 'image/png' });

beforeEach(() => {
  drawn = [];
  sizeOf = () => 10;
  picture.close.mockClear();
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async () => picture),
  );
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn(), fillRect: vi.fn() } as never);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function toBlob(this: HTMLCanvasElement, done, type) {
    drawn.push({ type: type ?? '', width: this.width, height: this.height });
    const bytes = new Uint8Array(sizeOf(type ?? '', this.width));
    const blob = new Blob([bytes], { type });
    blob.arrayBuffer = async () => bytes.buffer as ArrayBuffer;
    done(blob);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('makes a large picture smaller and gives it the id the server makes', async () => {
  const image = await readAttachedImage(photo());
  if (typeof image === 'string') throw new Error(image);
  expect(drawn).toEqual([{ type: 'image/webp', width: 2000, height: 500 }]);
  // sha256 of ten zero bytes.
  expect(image.id).toBe('01d448afd9280654');
  expect(image.url.startsWith('data:image/webp;base64,')).toBe(true);
  expect(sentImage(image)).toEqual({ name: '사진.png', data: 'AAAAAAAAAAAAAA==' });
  expect(imageBytes(image)).toBeGreaterThanOrEqual(10);
  expect(picture.close).toHaveBeenCalled();
});

it('tries JPEG and then a smaller size until the server takes it', async () => {
  sizeOf = (_, width) => (width > 1000 ? MAX_IMAGE_BYTES + 1 : 10);
  expect(typeof (await readAttachedImage(photo()))).toBe('object');
  expect(drawn.map(({ type, width }) => `${type} ${width}`)).toEqual([
    'image/webp 2000',
    'image/jpeg 2000',
    'image/webp 1400',
    'image/jpeg 1400',
    'image/webp 1000',
  ]);
});

it('says so when the file is no picture', async () => {
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn(async () => Promise.reject(new Error('no'))),
  );
  expect(await readAttachedFile(photo())).toBe('image');
  expect(isImage(new File([''], 'a.gif', { type: 'image/gif' }))).toBe(false);
});

it('takes a pasted picture, but not the one that comes along with pasted text', () => {
  const files = [photo('image.png')];
  const paste = (types: string[]) => pastedImages({ types, files } as unknown as DataTransfer);
  expect(paste(['Files'])).toEqual(files);
  expect(paste(['text/plain', 'text/html', 'Files'])).toEqual([]);
});
