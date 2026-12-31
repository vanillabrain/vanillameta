/** How a kind reads saved metrics of the company: calls in its script, or METRIC formulas in its cells. */
export type MetricReading = 'script' | 'formula';

type KindFacts = {
  /** For the model: "An artifact is one page, document, ..." */
  noun: string;
  /** For the model, after "Choose the kind: html for". */
  use: string;
  /** For the model: how the body of its answer is written. */
  answer: string;
  /** For an AI behind MCP: what `content` holds. */
  content: string;
  showsImages: boolean;
  readsMetrics: MetricReading | null;
  /** Whether a comment can hang on words of it. They are looked up in `content.markdown`. */
  commentsOnText: boolean;
} & (
  | {
      /** `content` is {html}. */
      body: 'html';
      /** Without this an answer is a remark, such as "only the title changed", and not the whole artifact. */
      wholeHas: RegExp;
    }
  | {
      /** `content` is {markdown}, or JSON that the model writes as it is. */
      body: 'markdown' | 'json';
    }
);

/**
 * The kinds of artifact, and every answer that depends on the kind. A new kind starts here: its type, the lists and the
 * texts for AIs follow, and the type check names what is missing. The web app has its own list
 * (api/aiArtifactKinds.ts). A test there compares the two and imports this file, so nothing is imported here.
 */
export const KIND_FACTS = {
  html: {
    noun: 'page',
    use: 'an interactive or visual page (tabs, a filter, a form, a layout with bars drawn in it)',
    answer: 'the complete HTML page, not escaped.',
    content: '{html}',
    showsImages: true,
    readsMetrics: 'script',
    commentsOnText: false,
    body: 'html',
    wholeHas: /<\/[a-z]/i,
  },
  document: {
    noun: 'document',
    use: 'prose such as notes, minutes, a report or a plan',
    answer:
      'GitHub-style Markdown (headings, lists, tables, links, quotes, code blocks). No raw HTML, and no images but the vm-image: addresses you are given.',
    content: '{markdown}',
    showsImages: true,
    readsMetrics: null,
    commentsOnText: true,
    body: 'markdown',
  },
  sheet: {
    noun: 'sheet',
    use: 'a table the person will read or edit row by row',
    answer:
      'JSON only, {"columns": ["name", ...], "rows": [[cell, ...], ...]}. Every row has one cell per column. A cell is a string, a number, a boolean or null.',
    content:
      '{columns: string[], rows: (string|number|boolean|null)[][]} (its formulas: see below)',
    showsImages: false,
    readsMetrics: 'formula',
    commentsOnText: false,
    body: 'json',
  },
  chart: {
    noun: 'chart',
    use: 'one simple chart',
    answer:
      'JSON only, {"chartType": "bar" | "line" | "area" | "pie", "labels": ["label", ...], "series": [{"name": "name", "data": [number, ...]}]}. Every series has one number per label. A pie has one series with no negative value.',
    content:
      '{chartType: bar|line|area|pie, labels: string[], series: [{name, data: number[]}]} (pie takes one series without negative values)',
    showsImages: false,
    readsMetrics: null,
    commentsOnText: false,
    body: 'json',
  },
  slides: {
    noun: 'slide deck',
    use: 'something to present, such as a talk, a pitch, a training or a PPT',
    answer: 'one <style>, then one <section> a slide, as in the slide rules below, not escaped.',
    content: '{html}',
    showsImages: true,
    readsMetrics: null,
    commentsOnText: false,
    body: 'html',
    wholeHas: /<\/section>/i,
  },
  design: {
    noun: 'design',
    use: 'something to look at and take as a picture, such as an event poster, a banner, a card or a mock-up of a screen',
    answer: 'one <section> a board, as in the design rules below, not escaped.',
    content: '{html}',
    showsImages: true,
    readsMetrics: null,
    commentsOnText: false,
    body: 'html',
    wholeHas: /<\/section>/i,
  },
} satisfies Record<string, KindFacts>;

/** A stored artifact can be of a kind that is not here, when the server went back to an older version. */
export type AiArtifactKind = keyof typeof KIND_FACTS;

export const AI_ARTIFACT_KINDS = Object.keys(KIND_FACTS) as [AiArtifactKind, ...AiArtifactKind[]];

export const isAiArtifactKind = (kind: string): kind is AiArtifactKind =>
  (AI_ARTIFACT_KINDS as string[]).includes(kind);

const writtenIn = (body: KindFacts['body']) =>
  AI_ARTIFACT_KINDS.filter(kind => KIND_FACTS[kind].body === body);
/** What an edit can change piece by piece, and what is always written whole. */
export const TEXT_KINDS = [...writtenIn('html'), ...writtenIn('markdown')];
export const JSON_KINDS = writtenIn('json');
/** All of them in the order in which the texts for AIs name them. */
export const NAMED_KINDS = [
  ...AI_ARTIFACT_KINDS.filter(kind => !JSON_KINDS.includes(kind)),
  ...JSON_KINDS,
];

/** "a, b or c" */
export const listed = (words: string[], last: 'and' | 'or') =>
  `${words.slice(0, -1).join(', ')} ${last} ${words[words.length - 1]}`;
