import { BadRequestException } from '@nestjs/common';
import { z } from 'zod';

/** The words and tables of a file, read in the browser. The file itself never reaches the server. */
export type AttachedFile = { name: string; text: string };

/** In step with the limits in the web app's attachedFile.ts, which cuts a longer file and says so. */
export const MAX_FILES = 3;
export const MAX_FILE_TEXT = 20_000;

const filesSchema = z
  .array(
    z.object({
      name: z.string().trim().min(1).max(200),
      text: z.string().trim().min(1).max(MAX_FILE_TEXT),
    }),
  )
  .max(MAX_FILES)
  .default([]);

export function filesOf(value: unknown): AttachedFile[] {
  const result = filesSchema.safeParse(value);
  if (!result.success)
    throw new BadRequestException(
      `files: at most ${MAX_FILES}, each with a name and 1 to ${MAX_FILE_TEXT} characters of text`,
    );
  return result.data as AttachedFile[];
}

/** The blocks of a prompt. What stands in them is the server's or the person's own word. */
const BLOCKS =
  'files|metrics|request|current_artifact|conversation|selected|looking_at|refused|formula_values';
const starts = (sign: string, names: string) =>
  new RegExp(`${sign}(?=\\s*(?:\\/\\s*)?(${names})\\b)`, 'gi');
const OF_ANY = starts('<', `${BLOCKS}|file|before|part|after`);
const OF_BLOCK = starts('<', BLOCKS);
const KEPT_APART = starts('<\\\\', BLOCKS);

/** Text in a block of a prompt, which cannot close its own block or open another one. */
export const asData = (text: string): string => text.replace(OF_ANY, '&lt;');

/**
 * The same for the artifact itself, which the model copies from. `asWritten` takes the sign out of the answer again,
 * also where the artifact held `<\/request>` with the sign from the start.
 */
export const asCopy = (text: string): string => text.replace(OF_BLOCK, '<\\');
export const asWritten = (answer: string): string => answer.replace(KEPT_APART, '<');

/** The files as the model reads them. */
export function filesBlock(files: AttachedFile[]): string[] {
  if (!files.length) return [];
  return [
    '<files>',
    ...files.map(
      ({ name, text }) =>
        `<file name=${JSON.stringify(name.replace(/[<>]/g, ' '))}>\n${asData(text)}\n</file>`,
    ),
    '</files>',
  ];
}
