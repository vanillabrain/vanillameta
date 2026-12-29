import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';
import { asData } from './ai-artifact-files';

/** What a person marked on the screen, and the words around it, which tell it from the same words elsewhere. */
export type SelectedPart = { text: string; before: string; after: string };

/** In step with selectedPart.ts in the web app, which shortens a longer part in the middle. */
const MAX_PART = 5000;
const MAX_AROUND = 300;
/** How much of it is kept with the turn. */
const KEPT = 500;

const selectionSchema = z.object({
  text: z.string().trim().min(1).max(MAX_PART),
  before: z.string().max(MAX_AROUND).default(''),
  after: z.string().max(MAX_AROUND).default(''),
});

export function selectionOf(value: unknown): SelectedPart | undefined {
  if (value === undefined || value === null) return undefined;
  const result = selectionSchema.safeParse(value);
  if (!result.success)
    throw new BadRequestException(
      `selected: 1 to ${MAX_PART} characters of text, and at most ${MAX_AROUND} before and after it`,
    );
  return result.data as SelectedPart;
}

export function keptPart(part: SelectedPart): string {
  // PostgreSQL refuses a text with a NUL character.
  const text = part.text.split('\0').join('');
  return text.length > KEPT ? `${text.slice(0, KEPT).replace(/[\ud800-\udbff]$/, '')}…` : text;
}

export function selectionBlock(selected?: SelectedPart): string[] {
  if (!selected) return [];
  const { text, before, after } = selected;
  return [
    '<selected>',
    `<before>${asData(before)}</before>`,
    `<part>${asData(text)}</part>`,
    `<after>${asData(after)}</after>`,
    '</selected>',
  ];
}
