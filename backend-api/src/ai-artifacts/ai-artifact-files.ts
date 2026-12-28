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

/** The files as the model reads them. A file cannot close its own block or open another one. */
export function filesBlock(files: AttachedFile[]): string[] {
  if (!files.length) return [];
  return [
    '<files>',
    ...files.map(({ name, text }) => {
      const body = text.replace(
        /<(?=\/?\s*(files?|request|current_artifact|conversation)\b)/gi,
        '&lt;',
      );
      return `<file name=${JSON.stringify(name.replace(/[<>]/g, ' '))}>\n${body}\n</file>`;
    }),
    '</files>',
  ];
}
