import type { FileProblem } from './attachedFile';

/** A picture made smaller here in the browser. `url` is the data: address it is shown and sent with. */
export type AttachedImage = { id: string; name: string; url: string };

const IMAGE_ENDINGS = ['png', 'jpg', 'jpeg', 'webp'];
export const IMAGE_TYPES = IMAGE_ENDINGS.map(ending => `.${ending}`).join(',');

/** In step with ai-artifact-images.ts on the server, which refuses more. */
export const MAX_IMAGE_BYTES = 1_500_000;
export const MAX_SENT_BYTES = 5_000_000;
/** More than the AI makes use of, and enough for a wide screen. */
const LONGEST_SIDE = 2000;

export const isImage = (file: File) =>
  IMAGE_ENDINGS.includes(/\.([^.]+)$/.exec(file.name)?.[1].toLowerCase() ?? '') ||
  IMAGE_ENDINGS.some(ending => file.type === `image/${ending}`);

const base64 = (url: string) => url.slice(url.indexOf(',') + 1);
export const sentImage = ({ name, url }: AttachedImage) => ({ name, data: base64(url) });
export const imageBytes = ({ url }: { url: string }) => Math.floor((base64(url).length * 3) / 4);

const written = (canvas: HTMLCanvasElement, type: string, quality: number) =>
  new Promise<Blob | null>(resolve => {
    canvas.toBlob(resolve, type, quality);
  });

const urlOf = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });

/** The same id that the server makes from the same bytes. */
async function idOf(blob: Blob) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()));
  return Array.from(hash.slice(0, 8), byte => byte.toString(16).padStart(2, '0')).join('');
}

/** Drawn again, so what a camera wrote into the file, such as the place, does not go along. */
async function smaller(picture: ImageBitmap): Promise<Blob | null> {
  for (const side of [LONGEST_SIDE, 1400, 1000]) {
    const scale = Math.min(1, side / Math.max(picture.width, picture.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(picture.width * scale));
    canvas.height = Math.max(1, Math.round(picture.height * scale));
    const context = canvas.getContext('2d');
    if (!context) return null;
    context.drawImage(picture, 0, 0, canvas.width, canvas.height);
    // Safari cannot write WebP and gives a PNG, which keeps what is see-through but may be large.
    let blob = await written(canvas, 'image/webp', 0.9); // eslint-disable-line no-await-in-loop
    if (blob && blob.size > MAX_IMAGE_BYTES) {
      context.globalCompositeOperation = 'destination-over';
      context.fillStyle = '#ffffff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      blob = await written(canvas, 'image/jpeg', 0.85); // eslint-disable-line no-await-in-loop
    }
    if (blob && blob.size <= MAX_IMAGE_BYTES) return blob;
  }
  return null;
}

export async function readAttachedImage(file: File): Promise<AttachedImage | FileProblem> {
  let picture: ImageBitmap;
  try {
    picture = await createImageBitmap(file);
  } catch {
    return 'image';
  }
  try {
    const blob = await smaller(picture);
    if (!blob) return 'image';
    return { id: await idOf(blob), name: file.name.normalize('NFC').trim().slice(-200) || 'image', url: await urlOf(blob) };
  } catch {
    return 'image';
  } finally {
    picture.close();
  }
}

/** The pictures on a clipboard. A table copied from Excel brings a picture of itself, and there the text is meant. */
export function pastedImages(data: DataTransfer): File[] {
  if (data.types.includes('text/plain')) return [];
  return Array.from(data.files).filter(isImage);
}
