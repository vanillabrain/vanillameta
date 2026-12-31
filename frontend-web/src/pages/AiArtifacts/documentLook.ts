/** How a document looks, both to who reads it and to who writes it. */
export const LOOK = {
  page: 'flex min-w-0 flex-col gap-4 text-[15px] leading-7 break-words',
  heading: 'font-semibold tracking-tight text-balance first:mt-0',
  h1: 'mt-8 text-[1.75rem] leading-9',
  h2: 'mt-7 text-xl leading-8',
  h3: 'mt-5 text-lg',
  h4: 'mt-4 text-base',
  h5: 'mt-4 text-base',
  h6: 'mt-4 text-sm',
  a: 'break-all text-primary underline',
  img: 'h-auto max-w-full rounded-lg',
  tableFrame: 'overflow-x-auto',
  table: 'w-full border-collapse text-sm',
  th: 'border-b border-border px-3 py-2 text-left font-semibold',
  td: 'border-b border-border px-3 py-2 tabular-nums',
  // The first row of a table is its heading.
  editedRow: 'first:text-left first:font-semibold',
  ul: 'flex list-disc flex-col gap-1 pl-6',
  taskList: 'flex list-none flex-col gap-1 pl-6',
  ol: 'flex list-decimal flex-col gap-1 pl-6',
  blockquote: 'flex flex-col gap-2 border-l-2 border-primary/40 pl-4 text-muted-foreground',
  pre: 'overflow-x-auto rounded-lg bg-muted p-4 text-sm [&_code]:p-0',
  code: 'rounded bg-muted px-1.5 py-0.5 font-mono text-[0.9em]',
  hr: 'border-border',
  source:
    'overflow-x-auto rounded-lg border border-dashed border-border p-4 font-mono text-sm whitespace-pre-wrap text-muted-foreground',
};
