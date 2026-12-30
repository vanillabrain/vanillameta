import { z } from 'mcp-zod';

const PAGE = 50;

export const artifactListInput = z
  .object({
    query: z
      .string()
      .max(200)
      .optional()
      .describe('Part of the title, in any case. Leave it out to list everything.'),
    offset: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe('nextOffset of the page before, with the same query.'),
  })
  .strict();

const plain = (text: string) => text.normalize('NFKC').trim().toLowerCase();

/** One page of a list, newest first, and whether there is more: an assistant must not take a page for all. */
export function artifactListPage<T extends { title: string }>(
  items: T[],
  { query = '', offset = 0 }: z.infer<typeof artifactListInput>,
) {
  const wanted = plain(query);
  const found = wanted ? items.filter(item => plain(item.title).includes(wanted)) : items;
  const end = offset + PAGE;
  return {
    items: found.slice(offset, end),
    total: found.length,
    nextOffset: end < found.length ? end : null,
  };
}
