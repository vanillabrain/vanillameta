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
/** What one revision may show: its reader gets all of it at once. */
export const MAX_SHOWN = { images: 20, bytes: 10_000_000 };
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

/** The images that a page or a document names, each once. */
export function shownImages(content: Record<string, unknown>): string[] {
  const text = content.html ?? content.markdown;
  if (typeof text !== 'string') return [];
  return [...new Set([...text.matchAll(REFERENCE)].map(([, id]) => id))];
}

/** Keeps the sent images that the new content shows. The others were only for the AI to look at. */
export async function keepImages(
  manager: EntityManager,
  artifactId: string,
  content: Record<string, unknown>,
  sent: SentImage[] = [],
): Promise<void> {
  const shown = shownImages(content);
  const added = new Map(
    sent.filter(({ id }) => shown.includes(id)).map(image => [image.id, image]),
  );
  if (!added.size) return;
  const known = await manager.find(AiArtifactImage, {
    where: { artifactId, id: In(shown) },
  });
  known.forEach(({ id }) => added.delete(id));
  if (!added.size) return;
  const bytes = [...known, ...added.values()].reduce((total, { data }) => total + bytesOf(data), 0);
  if (
    known.length + added.size > MAX_SHOWN.images ||
    bytes > MAX_SHOWN.bytes ||
    (await manager.countBy(AiArtifactImage, { artifactId })) + added.size > MAX_KEPT
  )
    throw refuse(
      'AI_ARTIFACT_IMAGES_FULL',
      '이 아티팩트에 넣을 수 있는 이미지의 수나 크기를 넘어 저장하지 않았습니다. 이미지를 줄이거나 새 아티팩트를 만들어 주세요.',
    );
  const createdAt = new Date().toISOString();
  await manager.insert(
    AiArtifactImage,
    [...added.values()].map(({ id, mediaType, data }) => ({
      artifactId,
      id,
      mediaType,
      data,
      createdAt,
    })),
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
  const shown = shownImages(content).slice(0, MAX_SHOWN.images);
  if (!shown.length) return {};
  const rows = await manager.findBy(AiArtifactImage, { artifactId, id: In(shown) });
  return Object.fromEntries(
    rows.map(({ id, mediaType, data }) => [id, `data:${mediaType};base64,${data}`]),
  );
}

/** How the model gets to know which picture is which, and how to show it. */
export const imageLabel = ({ id, name }: SentImage, index: number): string =>
  `Image ${index + 1}: ${JSON.stringify(name.replace(/[<>]/g, ' '))}, address vm-image:${id}`;
