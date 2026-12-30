import { z } from 'zod';

/** What went wrong in a web page while someone looked at it. `line`: in the page's own HTML. */
export type PageFailure = { kind: string; line: number | null; message: string };

const MAX_MESSAGE = 300;
const failedSchema = z.object({
  failed: z.object({
    kind: z.string().max(100),
    line: z.number().int().positive().max(200_000).nullable(),
    message: z.string(),
  }),
});

/** The failure that the frame of a web page tells of. The page itself may have made it up. */
export function failureFromFrame(message: unknown): PageFailure | undefined {
  const known = failedSchema.safeParse(message);
  if (!known.success) return undefined;
  const { kind, line, message: text } = known.data.failed;
  const words = text
    .slice(0, MAX_MESSAGE)
    .replace(/[\ud800-\udbff]$/, '')
    .replace(/\s+/g, ' ')
    .trim();
  return { kind: /^[A-Za-z]{1,40}$/.test(kind) ? kind : 'Error', line, message: words };
}
