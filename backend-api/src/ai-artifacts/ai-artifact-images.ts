import { BadRequestException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { EntityManager, In } from 'typeorm';
import { z } from 'zod';
import { AiArtifactImage } from './ai-artifact-image.entity';

/** A picture sent with a request, made smaller in the browser. */
export type SentImage = { id: string; name: string; mediaType: string; data: string };

/** In step with files/attachedImage.ts in the web app. */
export const MAX_IMAGE_BYTES = 1_500_000;
/** What one save may add, together. */
export const MAX_SENT_BYTES = 5_000_000;
/**
 * What one revision may show: its reader gets all of it at once. `drawn` counts an image each time it is
 * used, because the browser writes it into the page in every place.
 */
export const MAX_SHOWN = { images: 20, bytes: 10_000_000, drawn: 40_000_000 };
/** What an artifact keeps over all its revisions. */
export const MAX_KEPT = 100;

const REFERENCE = /vm-image:([0-9a-f]{16})(?![0-9a-f])/g;

const sentSchema = z
  .array(
    z.object({
      name: z.string().trim().min(1).max(200),
      data: z
        .string()
        .min(1)
        .max(Math.ceil(MAX_IMAGE_BYTES / 3) * 4),
    }),
  )
  .max(MAX_SHOWN.images)
  .default([]);

const refuse = (error: string, message: string) => new BadRequestException({ error, message });
const invalid = () =>
  refuse(
    'AI_ARTIFACT_IMAGE_INVALID',
    '이미지를 읽을 수 없습니다. PNG, JPG, WebP 파일을 넣어 주세요.',
  );

/** By its first bytes, never by what the request calls it. */
function mediaTypeOf(bytes: Buffer): string | null {
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png';
  if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg';
  if (
    bytes.subarray(0, 4).toString('latin1') === 'RIFF' &&
    bytes.subarray(8, 12).toString('latin1') === 'WEBP'
  )
    return 'image/webp';
  return null;
}

const bytesOf = (data: string) => Math.floor((data.length * 3) / 4);

export function imagesOf(value: unknown): SentImage[] {
  const result = sentSchema.safeParse(value);
  if (!result.success) throw invalid();
  const images = result.data.map(({ name, data }) => {
    const bytes = Buffer.from(data, 'base64');
    const mediaType = mediaTypeOf(bytes);
    // Node skips what is not base64, so only text that comes back the same is what was checked.
    if (!mediaType || bytes.toString('base64') !== data) throw invalid();
    const id = createHash('sha256').update(bytes).digest('hex').slice(0, 16);
    return { id, name, mediaType, data };
  });
  if (images.reduce((total, { data }) => total + bytesOf(data), 0) > MAX_SENT_BYTES)
    throw refuse(
      'AI_ARTIFACT_IMAGES_FULL',
      '한 번에 보낼 수 있는 이미지 크기를 넘었습니다. 나누어 넣어 주세요.',
    );
  return images;
}

/** Adds one picture that no revision shows yet. The same picture twice is one. */
export async function addImage(
  manager: EntityManager,
  artifactId: string,
  { id, mediaType, data }: SentImage,
): Promise<void> {
  if (await manager.existsBy(AiArtifactImage, { artifactId, id })) return;
  if ((await manager.countBy(AiArtifactImage, { artifactId })) >= MAX_KEPT)
    throw refuse(
      'AI_ARTIFACT_IMAGES_FULL',
      `This artifact already keeps ${MAX_KEPT} pictures. Use one of them or make a new artifact.`,
    );
  await manager.insert(AiArtifactImage, {
    artifactId,
    id,
    mediaType,
    data,
    createdAt: new Date().toISOString(),
  });
}

/** One picture that this content shows, or null. */
export async function shownImage(
  manager: EntityManager,
  artifactId: string,
  content: Record<string, unknown>,
  address: string,
): Promise<{ mediaType: string; data: string } | null> {
  const id = address.replace(/^vm-image:/, '');
  return shownImages(content).has(id)
    ? manager.findOneBy(AiArtifactImage, { artifactId, id })
    : null;
}

/** The images that a page or a document names, and how many times. */
function shownImages(content: Record<string, unknown>): Map<string, number> {
  const text = content.html ?? content.markdown;
  const uses = new Map<string, number>();
  if (typeof text === 'string')
    for (const [, id] of text.matchAll(REFERENCE)) uses.set(id, (uses.get(id) ?? 0) + 1);
  return uses;
}

/** Keeps the sent images that the new content shows. The others were only for the AI to look at. */
export async function keepImages(
  manager: EntityManager,
  artifactId: string,
  content: Record<string, unknown>,
  sent: SentImage[] = [],
): Promise<void> {
  const uses = shownImages(content);
  if (!uses.size) return;
  const known: { id: string; length: number | string }[] = await manager
    .createQueryBuilder(AiArtifactImage, 'i')
    .select('i.id', 'id')
    .addSelect('LENGTH(i.data)', 'length')
    .where({ artifactId, id: In([...uses.keys()]) })
    .getRawMany();
  const sizes = new Map(known.map(({ id, length }) => [id, Number(length)]));
  const added = sent.filter(({ id, data }) => {
    if (!uses.has(id) || sizes.has(id)) return false;
    sizes.set(id, data.length);
    return true;
  });
  // Also without a new image: earlier ones can be brought together in one revision.
  const shown = [...sizes].reduce((total, [, length]) => total + (length * 3) / 4, 0);
  const drawn = [...sizes].reduce((total, [id, length]) => total + length * uses.get(id), 0);
  if (
    sizes.size > MAX_SHOWN.images ||
    shown > MAX_SHOWN.bytes ||
    drawn > MAX_SHOWN.drawn ||
    (added.length &&
      (await manager.countBy(AiArtifactImage, { artifactId })) + added.length > MAX_KEPT)
  )
    throw refuse(
      'AI_ARTIFACT_IMAGES_FULL',
      '이 아티팩트에 넣을 수 있는 이미지의 수나 크기를 넘어 저장하지 않았습니다. 이미지를 줄이거나 새 아티팩트를 만들어 주세요.',
    );
  if (!added.length) return;
  const createdAt = new Date().toISOString();
  await manager.insert(
    AiArtifactImage,
    added.map(({ id, mediaType, data }) => ({
      artifactId,
      id,
      mediaType,
      data,
      createdAt,
    })),
  );
}

/** Gives a copy the pictures that the original shows now. Earlier ones stay with the original. */
export async function copyImages(
  manager: EntityManager,
  original: { id: string; content: Record<string, unknown> },
  copyId: string,
): Promise<void> {
  const shown = [...shownImages(original.content).keys()];
  if (!shown.length) return;
  const rows = await manager.find(AiArtifactImage, {
    where: { artifactId: original.id, id: In(shown) },
    take: MAX_SHOWN.images,
  });
  const createdAt = new Date().toISOString();
  if (rows.length)
    await manager.insert(
      AiArtifactImage,
      rows.map(row => ({ ...row, artifactId: copyId, createdAt })),
    );
}

/**
 * The images that this content shows, for someone who may read this content. An id of another artifact, or
 * of a revision the reader does not have, gives nothing away: only what the content names is looked up.
 */
export async function imagesFor(
  manager: EntityManager,
  artifactId: string,
  content: Record<string, unknown>,
): Promise<Record<string, string>> {
  const shown = [...shownImages(content).keys()];
  if (!shown.length) return {};
  // A save checks this too, but an address may be written down before its image is there.
  const rows = await manager.find(AiArtifactImage, {
    where: { artifactId, id: In(shown) },
    take: MAX_SHOWN.images,
  });
  return Object.fromEntries(
    rows.map(({ id, mediaType, data }) => [id, `data:${mediaType};base64,${data}`]),
  );
}

/** How the model gets to know which picture is which, and how to show it. */
export const imageLabel = ({ id, name }: SentImage, index: number): string =>
  `Image ${index + 1}: ${JSON.stringify(name.replace(/[<>]/g, ' '))}, address vm-image:${id}`;
