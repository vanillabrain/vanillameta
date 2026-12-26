import { AiArtifactKind } from './ai-artifact.entity';

export type ParsedArtifactAnswer = {
  kind: AiArtifactKind;
  title: string;
  content: Record<string, unknown>;
};

const KINDS: readonly string[] = ['html', 'document', 'sheet', 'chart'];

const HEADER =
  /(?:^|\n)[ \t]*kind:[ \t]*(\S+)[ \t]*\n\s*title:[ \t]*(\S[^\n]*)\n\s*---[ \t]*(?:\n|$)/;

/** A fence line: how many backticks it has, and whether a language follows them (then it only opens). */
function fenceOf(line: string): { ticks: number; opens: boolean } | null {
  const match = /^[ \t]*(`{3,})([^`]*)$/.exec(line);
  return match && { ticks: match[1].length, opens: match[2].trim() !== '' };
}

/** The backticks of the block still open after these lines, 0 when none is, null when they cannot nest. */
function openAfter(lines: string[]): number | null {
  let open = 0;
  for (const line of lines) {
    const fence = fenceOf(line);
    if (!fence || fence.ticks < open) continue;
    if (open && fence.opens) return null;
    open = open ? 0 : fence.ticks;
  }
  return open;
}

/** The lines before the last fence that can close a block of `ticks` backticks; null when none can. */
function beforeClose(lines: string[], ticks: number): string[] | null {
  const end = lines
    .map(fenceOf)
    .map(fence => !!fence && !fence.opens && fence.ticks >= ticks)
    .lastIndexOf(true);
  return end < 0 ? null : lines.slice(0, end);
}

/**
 * Whether the fence opened before the header ends right after it, so that it held the header only. The
 * same line can open a code block of a wrapped answer; that has code on the next line and ends in a fence.
 */
function closesHeader(lines: string[], outer: number): boolean {
  const first = fenceOf(lines[0]);
  if (!first || first.opens || first.ticks < outer || openAfter(lines.slice(1)) !== 0) return false;
  return !lines[1]?.trim() || !fenceOf(lines[lines.length - 1]);
}

/**
 * Takes off a fence that a model put around its answer (`outer` is its backticks, 0 without one), with any
 * remark after it, or around the body. A document may hold fences of its own: there only a `markdown`
 * fence that ends the body counts as one around it, and a fence comes off only when every block left
 * inside is closed. Otherwise the body stays as written.
 */
function unwrapBody(body: string, kind: AiArtifactKind, outer: number): string {
  let lines = body.trim().split('\n');
  if (outer && closesHeader(lines, outer)) {
    lines = lines.slice(1).join('\n').trim().split('\n');
    outer = 0;
  }
  const inside = outer ? beforeClose(lines, outer) : null;
  const first = fenceOf(lines[0]);
  if (kind === 'document') {
    const wrapped = /^`+(?:markdown|md)[ \t]*$/i.test(lines[0]);
    const own = wrapped && first ? beforeClose(lines.slice(1), first.ticks) : null;
    if (inside && openAfter(inside) === 0) lines = inside;
    else if (own && own.length === lines.length - 2 && openAfter(own) === 0) lines = own;
  } else if (first) {
    lines = beforeClose(lines.slice(1), first.ticks) ?? lines.slice(1);
  } else if (inside) {
    lines = inside;
  }
  return lines.join('\n').trim();
}

/**
 * Reads the model's answer: `kind:`, `title:`, a `---` line, then the raw body. The body is not escaped,
 * so HTML and Markdown come through as written. Words before the header, blank lines in it and a fence
 * around the answer are passed over, because models add them. Null when there is no such header or body.
 * The content is not checked against its schema here.
 */
export function parseArtifactAnswer(raw: string): ParsedArtifactAnswer | null {
  const text = raw.replace(/\r\n?/g, '\n');
  const header = HEADER.exec(text);
  if (!header) return null;
  const kind = header[1];
  const title = header[2].trim();
  if (!KINDS.includes(kind) || title.length > 200) return null;
  const body = unwrapBody(
    text.slice(header.index + header[0].length),
    kind as AiArtifactKind,
    openAfter(text.slice(0, header.index).split('\n')) ?? 0,
  );
  if (!body) return null;
  const artifactKind = kind as AiArtifactKind;
  if (artifactKind === 'html') return { kind: artifactKind, title, content: { html: body } };
  if (artifactKind === 'document')
    return { kind: artifactKind, title, content: { markdown: body } };
  let content: unknown;
  try {
    content = JSON.parse(body);
  } catch {
    return null;
  }
  if (!content || typeof content !== 'object' || Array.isArray(content)) return null;
  return { kind: artifactKind, title, content: content as Record<string, unknown> };
}

/** The body of an artifact as the model writes it back: raw for html and document, JSON otherwise. */
export function artifactBody(kind: AiArtifactKind, content: Record<string, unknown>): string {
  if (kind === 'html') return String(content.html ?? '');
  if (kind === 'document') return String(content.markdown ?? '');
  return JSON.stringify(content, null, 2);
}
