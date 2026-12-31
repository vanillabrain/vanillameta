import { priorityOn } from './dress';
import { cleanSection, finishedSlides, parsed, readSlide } from '../slides/deck';
import {
  attributeProblems,
  cssProblems,
  DESIGN_ID,
  DESIGN_LIMITS,
  DESIGN_TAGS,
  DesignProblem,
  DesignProblemCode,
  FoundProblem,
  openProblems,
} from './rules';

export type BoardSize = { width: number; height: number };
/** `html`: the section of the board, with only what a board is drawn with. */
export type Board = BoardSize & { id: string; name: string; html: string };

const TAGS = new Set(DESIGN_TAGS.toLowerCase().split(' '));

/** The second lock, as for a slide. Fields and an <aside> are a part of what is drawn. */
export function cleanBoard(section: Element) {
  cleanSection(section, TAGS);
  section.removeAttribute('hidden');
  return section;
}

const attributesOf = (element: Element): FoundProblem[] =>
  Array.from(element.attributes).flatMap(({ name, value }) =>
    attributeProblems(element.tagName.toLowerCase(), name.toLowerCase(), value),
  );

function outsideOf(page: Document): FoundProblem[] {
  const wrappers = [page.documentElement, page.head, page.body].filter(Boolean);
  const loose = wrappers.flatMap(part =>
    Array.from(part.childNodes).flatMap(node => {
      if (node instanceof Element)
        return node.tagName === 'SECTION' || wrappers.includes(node as HTMLElement) ? [] : [node.tagName];
      return node.nodeType === Node.TEXT_NODE && node.textContent.trim() ? [node.textContent.trim().slice(0, 40)] : [];
    }),
  );
  const marked = wrappers
    .flatMap(part => Array.from(part.attributes).map(({ name }) => name))
    .filter(name => name !== 'lang');
  return [...loose, ...marked].map(detail => ({ code: 'outside', detail }));
}

function contentOf(board: Element): FoundProblem[] {
  const found = attributesOf(board);
  const open = Array.from(board.children, element => ({ element, depth: 1 }));
  let isDeep = false;
  while (open.length) {
    const { element, depth } = open.pop();
    const tag = element.tagName.toLowerCase();
    isDeep ||= depth > DESIGN_LIMITS.depth;
    if (tag === 'script') found.push({ code: 'script', detail: '<script>' });
    else if (tag === 'section') found.push({ code: 'nested', detail: element.id });
    else if (!TAGS.has(tag)) found.push({ code: 'tag', detail: `<${tag}>` });
    else if (tag === 'style') found.push(...cssProblems(element.textContent));
    found.push(...attributesOf(element));
    for (const child of Array.from(element.children)) open.push({ element: child, depth: depth + 1 });
  }
  if (isDeep) found.push({ code: 'depth', detail: '' });
  return found;
}

const sideOf = (text: string | null) => {
  const side = /^\d{1,5}$/.test((text ?? '').trim()) ? Number(text) : 0;
  return side >= DESIGN_LIMITS.side.min && side <= DESIGN_LIMITS.side.max ? side : null;
};

/**
 * The same answer as design-boards.ts on the server; shared/design-board-cases.json holds both to it. `unsaved`: what
 * someone has not saved yet, which is shown and changed even while it is too long to save.
 */
export function readDesign(
  html: string,
  { unsaved }: { unsaved?: boolean } = {},
): { boards: Board[]; problems: DesignProblem[] } {
  if (!unsaved && html.length > DESIGN_LIMITS.characters) return { boards: [], problems: [{ code: 'too-long' }] };
  // With an element left open a parser makes other boards than were written.
  const open = openProblems(html);
  if (open.length) return { boards: [], problems: open };
  const page = parsed(html);
  const sections = Array.from(page.body?.children ?? []).filter(({ tagName }) => tagName === 'SECTION');
  const problems = new Map<string, DesignProblem>();
  const add = (code: DesignProblemCode, detail?: string, board?: string) =>
    problems.set(JSON.stringify([code, board, detail]), { code, ...(board && { board }), ...(detail && { detail }) });

  if (!sections.length) add('no-board');
  if (sections.length > DESIGN_LIMITS.boards) add('too-many', String(sections.length));
  outsideOf(page).forEach(({ code, detail }) => add(code, detail));
  const boards: Board[] = [];
  const used = new Set<string>();
  sections.forEach((section, index) => {
    const { id } = section;
    const name = (section.getAttribute('data-name') ?? '').trim();
    const width = sideOf(section.getAttribute('data-width'));
    const height = sideOf(section.getAttribute('data-height'));
    const hasId = DESIGN_ID.test(id);
    const hasName = !!name && name.length <= DESIGN_LIMITS.name;
    const known = hasId ? id : undefined;
    if (!hasId) add('id', `board ${index + 1}`);
    if (used.has(id)) add('same-id', undefined, known);
    if (!hasName) add('name', undefined, known);
    if (!width || !height) add('size', undefined, known);
    if (section.hasAttribute('data-remove')) add('attribute', 'data-remove', known);
    contentOf(section).forEach(({ code, detail }) => add(code, detail, known));
    if (hasId && !used.has(id) && hasName && width && height)
      boards.push({ id, name, width, height, html: cleanBoard(section).outerHTML });
    used.add(id);
  });
  return { boards, problems: Array.from(problems.values()) };
}

export const designText = (boards: Board[]) => boards.map(({ html }) => html).join('\n\n');

export function withBoard(board: Board, change: Partial<BoardSize & { name: string; background: string }>): Board {
  const { background, ...facts } = change;
  const next = { ...board, ...facts };
  const section = readSlide(board.html);
  section.setAttribute('data-name', next.name);
  section.setAttribute('data-width', String(next.width));
  section.setAttribute('data-height', String(next.height));
  if (background !== undefined) section.style.setProperty('background', background, priorityOn(section));
  return { ...next, html: section.outerHTML };
}

/** The rules of a board often name it by its id, and must go on to reach the copy. */
export function copyOf(board: Board, id: string, name: string): Board {
  const section = readSlide(board.html);
  section.id = id;
  // Only in a selector: a colour such as #b1b1b1 stands in front of a ; or a }.
  const own = new RegExp(`#${board.id}(?![\\w-])(?=[^{};]*\\{)`, 'g');
  section.querySelectorAll('style').forEach(style => {
    style.textContent = style.textContent.replace(own, `#${id}`);
  });
  return withBoard({ ...board, id, html: section.outerHTML }, { name });
}

export function freeBoardId(boards: Board[]) {
  let number = 1;
  while (boards.some(({ id }) => id === `b${number}`)) number += 1;
  return `b${number}`;
}

const escaped = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** What a design that someone starts by hand has on it. */
export function firstDesign({ title, place }: { title: string; place: string }): Board {
  const html = `<section id="b1" data-name="A" data-width="1080" data-height="1350" style="background: #1e2a4a; color: #ffffff">
  <div style="position: absolute; left: 96px; top: 400px; width: 120px; height: 12px; background: #f5b841"></div>
  <h1 style="position: absolute; left: 96px; top: 452px; width: 888px; margin: 0; font-size: 112px; font-weight: 800; line-height: 1.2">${escaped(
    title,
  )}</h1>
  <p style="position: absolute; left: 96px; top: 1190px; width: 888px; margin: 0; font-size: 40px">${escaped(place)}</p>
</section>`;
  return readDesign(html).boards[0];
}

/** An answer that is still being written, up to the last board that is finished. */
export const finishedBoards = finishedSlides;

/** A design while an answer to an edit is written: each finished board takes its place, and the others stay. */
export function withFinished(html: string, answer: string) {
  const written = new Map(readDesign(finishedBoards(answer) ?? '').boards.map(board => [board.id, board]));
  if (!written.size) return html;
  const { boards } = readDesign(html);
  const added = Array.from(written.values()).filter(({ id }) => !boards.some(board => board.id === id));
  return designText([...boards.map(board => written.get(board.id) ?? board), ...added]);
}
