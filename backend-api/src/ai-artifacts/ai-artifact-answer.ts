import { AiArtifactKind, isAiArtifactKind, KIND_FACTS } from './ai-artifact-kinds';
import { answeredBoards } from './design/design-boards';

export type ParsedArtifactAnswer = {
  kind: AiArtifactKind;
  title: string;
  content: Record<string, unknown>;
};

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
  if (KIND_FACTS[kind].body === 'markdown') {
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

/** The lines around the parts of a change block. An edit may answer with such blocks instead of a body. */
export const CHANGE_MARKS = {
  find: '<<<<<<< FIND',
  replace: '======= REPLACE WITH',
  end: '>>>>>>> END',
} as const;

/** Which mark a line is, also when the model wrote a sign too many or left a space out. */
function markOf(line: string): keyof typeof CHANGE_MARKS | null {
  const mark = /^\s*(?:<{5,} ?(FIND)|={5,} ?(REPLACE) WITH|>{5,} ?(END))\s*$/.exec(line);
  if (!mark) return null;
  return mark[1] ? 'find' : mark[2] ? 'replace' : 'end';
}

const hasMarks = (text: string) => text.split('\n').some(line => markOf(line));
/** Such as the marks of a merge conflict, which a model may write instead of the asked ones. */
const hasOtherMarks = (text: string) => /^[ \t]*(<{7}|>{7})/m.test(text);

/** The first line that is written, after the fence if there is one. */
function firstLine(body: string): string {
  const lines = body.split('\n').filter(line => line.trim());
  return (lines[0] && fenceOf(lines[0]) ? lines[1] : lines[0]) ?? '';
}

/**
 * Takes the blank lines off both ends of the found text, and as many at most off the new one. A blank line
 * copied by mistake would match the line break itself, and join two lines.
 */
function withoutEdgeBlanks(find: string[], replace: string[]): [string[], string[]] {
  const blank = (line?: string) => line !== undefined && !line.trim();
  const [from, to] = [[...find], [...replace]];
  while (blank(from[0])) {
    from.shift();
    if (blank(to[0])) to.shift();
  }
  while (blank(from[from.length - 1])) {
    from.pop();
    if (blank(to[to.length - 1])) to.pop();
  }
  return [from, to];
}

/**
 * The current text with every change block of the answer made, or null when one cannot be made for sure:
 * its text is not there exactly once, two blocks overlap, or a block is not finished. Words between the
 * blocks are passed over, but not marks of another kind: they may be a change too. Lines that are removed
 * take their line break along: a blank line would end a Markdown table.
 */
function withChanges(answer: string, current: string, lineEnd = '\n'): string | null {
  const changes: Array<{ at: number; end: number; text: string }> = [];
  let part: 'none' | 'find' | 'replace' = 'none';
  let find: string[] = [];
  let replace: string[] = [];
  for (const line of answer.split('\n')) {
    const mark = markOf(line);
    if (mark === 'find') {
      if (part !== 'none') return null;
      [part, find, replace] = ['find', [], []];
    } else if (mark === 'replace') {
      if (part !== 'find') return null;
      part = 'replace';
    } else if (mark === 'end') {
      // Models know the bare mark from merge conflicts. More than one may be a Markdown heading's underline.
      const bare = part === 'find' ? find.filter(text => text.trim() === '=======') : [];
      if (bare.length === 1) {
        replace = find.splice(find.indexOf(bare[0])).slice(1);
        part = 'replace';
      }
      if (part !== 'replace') return null;
      part = 'none';
      [find, replace] = withoutEdgeBlanks(find, replace);
      const text = find.join(lineEnd);
      const at = current.indexOf(text);
      if (!text.trim() || at < 0 || current.indexOf(text, at + 1) >= 0) return null;
      const made = replace.join(lineEnd);
      const end = at + text.length;
      const wholeLines = (at === 0 || current[at - 1] === '\n') && current[end] === '\n';
      changes.push({ at, end: !made && wholeLines ? end + 1 : end, text: made });
    } else if (part === 'find') find.push(line);
    else if (part === 'replace') replace.push(line);
    else if (hasOtherMarks(line)) return null;
  }
  if (part !== 'none' || !changes.length) return null;
  changes.sort((a, b) => a.at - b.at);
  let result = '';
  let from = 0;
  for (const change of changes) {
    if (change.at < from) return null;
    result += current.slice(from, change.at) + change.text;
    from = change.end;
  }
  return result + current.slice(from);
}

/**
 * Reads the model's answer: `kind:`, `title:`, a `---` line, then the raw body. The body is not escaped,
 * so HTML and Markdown come through as written. Words before the header, blank lines in it and a fence
 * around the answer are passed over, because models add them. Null when there is no such header or body.
 * The content is not checked against its schema here.
 */
export function parseArtifactAnswer(raw: string): ParsedArtifactAnswer | null {
  const answer = splitAnswer(raw);
  return answer && contentOf(answer, unwrapBody(answer.body, answer.kind, answer.outer));
}

/** Whether a body without change blocks is an artifact, and not a remark such as "only the title changed". */
function isWhole({ kind, content }: ParsedArtifactAnswer, before: string): boolean {
  const facts = KIND_FACTS[kind];
  if (facts.body === 'html') return facts.wholeHas.test(String(content.html));
  if (facts.body === 'json') return true;
  const body = String(content.markdown);
  const lines = new Set(before.split('\n').filter(line => line.trim()));
  return body.length * 4 > before.length || body.split('\n').some(line => lines.has(line));
}

/**
 * Reads the answer to an edit: a whole artifact as above, or a header with change blocks for the current
 * body, or the header alone when only the title changes. Null when that does not fit the current
 * artifact, so that the caller can ask for the whole. Text with marks in it is taken for a whole
 * artifact only after the whole was asked for (`askedWhole`), and never when it starts with one. A very
 * short document is then what the person wanted, too.
 *
 * Of a design only the changed boards come back, and the others stay the same to the letter. Throws
 * DesignEditError with the reason when one of them cannot be used.
 */
export function parseArtifactEdit(
  raw: string,
  current: { title: string; body: string },
  askedWhole = false,
): ParsedArtifactAnswer | null {
  const answer = splitAnswer(raw);
  if (!answer) return null;
  // Nothing but the end of a fence or one more separator.
  if (/^[\s`-]*$/.test(answer.body))
    return answer.title === current.title ? null : contentOf(answer, current.body);
  const isDesign = answer.kind === 'design';
  const lineEnd = isDesign && current.body.includes('\r\n') ? '\r\n' : '\n';
  const before = isDesign ? current.body : current.body.replace(/\r\n?/g, '\n');
  const changes = hasMarks(before)
    ? markOf(firstLine(answer.body)) === 'find'
    : hasMarks(answer.body);
  if (!changes) {
    const doubtful = askedWhole ? firstLine(answer.body) : answer.body;
    if (hasMarks(doubtful) || hasOtherMarks(doubtful)) return null;
    const whole = parseArtifactAnswer(raw);
    if (whole && isDesign && isWhole(whole, before))
      return { ...whole, content: { html: answeredBoards(before, String(whole.content.html)) } };
    if (!whole || isWhole(whole, before)) return whole;
    return askedWhole && KIND_FACTS[whole.kind].body === 'markdown' ? whole : null;
  }
  const body = withChanges(answer.body, before, lineEnd);
  return body === null ? null : contentOf(answer, body);
}

type AnswerParts = { kind: AiArtifactKind; title: string; body: string; outer: number };

/** The header, and the text after it as written. `outer`: the backticks of a fence opened before it. */
function splitAnswer(raw: string): AnswerParts | null {
  const text = raw.replace(/\r\n?/g, '\n');
  const header = HEADER.exec(text);
  if (!header) return null;
  const kind = header[1];
  const title = header[2].trim();
  if (!isAiArtifactKind(kind) || title.length > 200) return null;
  return {
    kind,
    title,
    body: text.slice(header.index + header[0].length),
    outer: openAfter(text.slice(0, header.index).split('\n')) ?? 0,
  };
}

function contentOf({ kind, title }: AnswerParts, body: string): ParsedArtifactAnswer | null {
  if (!body.trim()) return null;
  const written = KIND_FACTS[kind].body;
  if (written !== 'json') return { kind, title, content: { [written]: body } };
  let content: unknown;
  try {
    content = JSON.parse(body);
  } catch {
    return null;
  }
  if (!content || typeof content !== 'object' || Array.isArray(content)) return null;
  return { kind, title, content: content as Record<string, unknown> };
}

const PROPOSAL = /^[ \t]*metric:\s*(\{[\s\S]*?\})[ \t]*(?:\n|$)/m;

/** Takes the `metric:` line out of the words before the body, so that the rest reads as an answer without one. */
export function takeProposal(raw: string): { text: string; proposal: unknown } {
  const text = raw.replace(/\r\n?/g, '\n');
  const body = /^[ \t]*---[ \t]*$/m.exec(text)?.index ?? text.length;
  const found = PROPOSAL.exec(text.slice(0, body));
  if (!found) return { text: raw, proposal: null };
  let proposal: unknown = null;
  try {
    proposal = JSON.parse(found[1]);
  } catch {
    // The reply still says what is missing.
  }
  return {
    text: text.slice(0, found.index) + text.slice(found.index + found[0].length),
    proposal,
  };
}

/** What the model says to the person is cut here, long before it could be an artifact of its own. */
const LONGEST_REPLY = 4000;

/** The words to the person before the header, or null when there are none. */
export function replyOf(raw: string): string | null {
  const text = raw.replace(/\r\n?/g, '\n');
  const said = text
    .slice(0, HEADER.exec(text)?.index ?? text.length)
    .split('\n')
    .filter(line => !fenceOf(line) && !/^\s*---\s*$/.test(line))
    .join('\n')
    .replace(/^\s*reply:/i, '')
    .trim();
  return said ? said.slice(0, LONGEST_REPLY) : null;
}

/**
 * The answer to a question: the words after `reply:` and no artifact. Null when there is an artifact, or
 * something that was meant as one but cannot be read; that must not pass for an answer. A separator or lines of
 * code after the words are taken for a body without its header, unless the model was `askedAgain` and still answers so.
 */
export function parseReplyOnly(raw: string, askedAgain = false): string | null {
  const text = raw.replace(/\r\n?/g, '\n');
  const meant = /^[ \t]*(kind|title):|<!doctype|<html/im.test(text);
  if (!/^\s*(`{3,}.*\n\s*)?reply:/i.test(text) || meant) return null;
  if (!askedAgain && /^[ \t]*(\{|<[a-z]|---[^\S\n]*\n\s*\S)/im.test(text)) return null;
  return hasMarks(text) || hasOtherMarks(text) ? null : replyOf(text);
}

export type ArtifactDraftEvent =
  | { type: 'draft'; kind: AiArtifactKind; title: string }
  | { type: 'text'; text: string };

/** Characters to look for a header in. Past them the answer is not one that can be shown. */
const HEADER_WITHIN = 8000;

/**
 * Turns an answer that is still being written into events for a preview: `draft` when its header is
 * complete, then the body piece by piece, without a fence that opens it. Change blocks are not a text to
 * show, so after the `draft` they give nothing. Only the preview reads this;
 * what is saved comes from `parseArtifactAnswer` over the whole answer.
 */
export class ArtifactDraftReader {
  private waiting = '';
  private stage: 'header' | 'first line' | 'body' | 'none' = 'header';
  private kind: AiArtifactKind;

  push(delta: string): ArtifactDraftEvent[] {
    const events: ArtifactDraftEvent[] = [];
    if (this.stage === 'none') return events;
    this.waiting += delta.replace(/\r/g, '');
    if (this.stage === 'header') {
      const header = HEADER.exec(this.waiting);
      const unknown = header && !isAiArtifactKind(header[1]);
      if (unknown || (!header && this.waiting.length > HEADER_WITHIN)) this.stage = 'none';
      if (!header || unknown) return events;
      this.kind = header[1] as AiArtifactKind;
      this.waiting = this.waiting.slice(header.index + header[0].length);
      this.stage = 'first line';
      events.push({ type: 'draft', kind: this.kind, title: header[2].trim().slice(0, 200) });
    }
    if (this.stage === 'first line') {
      this.waiting = this.waiting.replace(/^\s*\n/, '');
      const [line, ...rest] = this.waiting.split('\n');
      const [text, ...later] = fenceOf(line) ? rest : [line, ...rest];
      // A line that may still turn out to be a fence or a change block waits for its end.
      const open = /^\s*(`|$)/.test(text ?? '') || CHANGE_MARKS.find.startsWith(text.trim());
      if (!later.length && open) return events;
      if (markOf(firstLine(this.waiting)) === 'find') {
        this.stage = 'none';
        return events;
      }
      const wraps =
        KIND_FACTS[this.kind].body !== 'markdown' || /^\s*`+(?:markdown|md)\s*$/i.test(line);
      if (fenceOf(line) && wraps) this.waiting = rest.join('\n');
      this.stage = 'body';
    }
    if (this.waiting) events.push({ type: 'text', text: this.waiting });
    this.waiting = '';
    return events;
  }
}

/** The body of an artifact as the model writes it back: raw for html and markdown, JSON otherwise. */
export function artifactBody(kind: AiArtifactKind, content: Record<string, unknown>): string {
  const { body } = KIND_FACTS[kind];
  return body === 'json' ? JSON.stringify(content, null, 2) : String(content[body] ?? '');
}
