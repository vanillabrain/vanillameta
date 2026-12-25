import { AiArtifactKind } from './ai-artifact.entity';

export type ParsedArtifactAnswer = {
  kind: AiArtifactKind;
  title: string;
  content: Record<string, unknown>;
};

const KINDS: readonly string[] = ['html', 'document', 'sheet', 'chart'];

const HEADER =
  /(?:^|\n)[ \t]*kind:[ \t]*(\S+)[ \t]*\n\s*title:[ \t]*(\S[^\n]*)\n\s*---[ \t]*(?:\n|$)/;
const FENCE = /^[ \t]*```/;
const CLOSING_FENCE = /^[ \t]*```[ \t]*$/;

/** The lines inside the outer fence. A remark after the closing fence goes with it. */
function insideFence(lines: string[]): string[] {
  const end = lines.map(line => CLOSING_FENCE.test(line)).lastIndexOf(true);
  return end < 0 ? lines : lines.slice(0, end);
}

/**
 * Takes off a fence that a model put around its answer or around the body. A document may hold fences of
 * its own, so there only a `markdown` fence, or one opened before the header, is taken for a wrapper, and
 * only when the fences left inside pair up.
 */
function unwrapBody(body: string, kind: AiArtifactKind, openedBefore: boolean): string {
  const lines = body.trim().split('\n');
  const opensHere = kind === 'document' ? /^```(?:markdown|md)[ \t]*$/i : FENCE;
  if (kind !== 'document') {
    if (opensHere.test(lines[0])) return insideFence(lines.slice(1)).join('\n').trim();
    return (openedBefore ? insideFence(lines) : lines).join('\n').trim();
  }
  const inner = opensHere.test(lines[0]) ? lines.slice(1) : openedBefore ? lines : null;
  if (!inner || !CLOSING_FENCE.test(inner[inner.length - 1] ?? '')) return lines.join('\n');
  const content = inner.slice(0, -1);
  const paired = content.filter(line => FENCE.test(line)).length % 2 === 0;
  return (paired ? content : lines).join('\n').trim();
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
  const openedBefore =
    text
      .slice(0, header.index)
      .split('\n')
      .filter(line => FENCE.test(line)).length %
      2 ===
    1;
  const body = unwrapBody(
    text.slice(header.index + header[0].length),
    kind as AiArtifactKind,
    openedBefore,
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
