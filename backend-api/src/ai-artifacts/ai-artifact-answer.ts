import { AiArtifactKind } from './ai-artifact.entity';

export type ParsedArtifactAnswer = {
  kind: AiArtifactKind;
  title: string;
  content: Record<string, unknown>;
};

const KINDS: readonly string[] = ['html', 'document', 'sheet', 'chart'];

/** Takes a code fence off text that is wrapped in one, which models add now and then. */
const unfence = (text: string) => {
  const match = /^```[^\n]*\n([\s\S]*?)\n?```$/.exec(text);
  return match ? match[1] : text;
};

/**
 * Reads the model's answer: a header of exactly two lines (`kind:` and `title:`), a `---` line, then the
 * raw body. The body is not escaped, so HTML and Markdown come through as written. Null for any other
 * shape. The content is not checked against its schema here.
 */
export function parseArtifactAnswer(raw: string): ParsedArtifactAnswer | null {
  const text = unfence(raw.replace(/\r\n?/g, '\n').trim());
  const separator = text.indexOf('\n---\n');
  if (separator < 0) return null;
  const header = text
    .slice(0, separator)
    .split('\n')
    .map(line => line.trim());
  const body = unfence(text.slice(separator + '\n---\n'.length).trim()).trim();
  if (header.length !== 2 || !body) return null;
  const kind = /^kind:\s*(\S+)$/.exec(header[0])?.[1];
  const title = /^title:\s*(.+)$/.exec(header[1])?.[1]?.trim();
  if (!kind || !KINDS.includes(kind) || !title || title.length > 200) return null;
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
