import { defaultTreeAdapter as tree, DefaultTreeAdapterTypes as Dom, parse } from 'parse5';
import {
  attributeProblems,
  cssProblems,
  DESIGN_ID,
  DESIGN_LIMITS,
  DESIGN_TAGS,
  DesignProblem,
  DesignProblemCode,
  DRAWN_AGAIN,
  DrawnPart,
  drawsTooMuch,
  FoundProblem,
  isMadeAgain,
  MADE_AGAIN,
  openProblems,
} from './design-rules';

/** `start` and `end`: where the section stands in the html. */
export type BoardPlace = {
  id: string;
  name: string;
  width: number;
  height: number;
  start: number;
  end: number;
};

const TAGS = new Set(DESIGN_TAGS.toLowerCase().split(' '));

const nameOf = ({ prefix, name }: Dom.Element['attrs'][number]) =>
  (prefix ? `${prefix}:${name}` : name).toLowerCase();
const valueOf = (element: Dom.Element, name: string) =>
  element.attrs.find(attribute => nameOf(attribute) === name)?.value ?? '';
const sideOf = (text: string) => {
  const side = /^\d{1,5}$/.test(text.trim()) ? Number(text) : 0;
  return side >= DESIGN_LIMITS.side.min && side <= DESIGN_LIMITS.side.max ? side : null;
};
const isSection = (node: Dom.ChildNode): node is Dom.Element =>
  tree.isElementNode(node) && node.tagName === 'section';
const attributesOf = (element: Dom.Element): FoundProblem[] =>
  element.attrs.flatMap(attribute =>
    attributeProblems(element.tagName.toLowerCase(), nameOf(attribute), attribute.value),
  );

/** What stands beside the boards. A parser puts it into the head or the body, wherever it was written. */
function outsideOf(page: Dom.Document): FoundProblem[] {
  const html = page.childNodes.find(tree.isElementNode);
  const parts = (html?.childNodes ?? []).filter(tree.isElementNode);
  const loose = [html, ...parts].flatMap(part =>
    (part?.childNodes ?? []).flatMap(node => {
      if (isSection(node) || (tree.isElementNode(node) && parts.includes(node))) return [];
      if (tree.isElementNode(node)) return [`<${node.tagName}>`];
      return tree.isTextNode(node) && node.value.trim() ? [node.value.trim().slice(0, 40)] : [];
    }),
  );
  const wrappers = [html, ...parts].flatMap(part => part?.attrs.map(nameOf) ?? []);
  return [...loose, ...wrappers.filter(name => name !== 'lang')].map(detail => ({
    code: 'outside',
    detail,
  }));
}

function contentOf(board: Dom.Element): FoundProblem[] {
  const found = attributesOf(board);
  const open: { node: Dom.ChildNode; depth: number }[] = [];
  const enter = (element: Dom.Element, depth: number) => {
    for (let at = element.childNodes.length - 1; at >= 0; at -= 1)
      open.push({ node: element.childNodes[at], depth });
  };
  enter(board, 1);
  let isDeep = false;
  const parts: DrawnPart[] = [{ depth: 0, id: valueOf(board, 'id'), uses: null }];
  while (open.length) {
    const { node, depth } = open.pop();
    if (!tree.isElementNode(node)) continue;
    const tag = node.tagName.toLowerCase();
    isDeep ||= depth > DESIGN_LIMITS.depth;
    const uses = tag === 'use' ? valueOf(node, 'href') || valueOf(node, 'xlink:href') : null;
    parts.push({ depth, id: valueOf(node, 'id'), uses });
    if (tag === 'script') found.push({ code: 'script', detail: '<script>' });
    else if (tag === 'section') found.push({ code: 'nested', detail: valueOf(node, 'id') });
    else if (!TAGS.has(tag)) found.push({ code: 'tag', detail: `<${tag}>` });
    else if (tag === 'style')
      found.push(
        ...cssProblems(
          node.childNodes.map(child => (tree.isTextNode(child) ? child.value : '')).join(''),
        ),
      );
    found.push(...attributesOf(node));
    enter(node, depth + 1);
  }
  if (isDeep) found.push({ code: 'depth', detail: '' });
  if (drawsTooMuch(parts)) found.push(DRAWN_AGAIN);
  return found;
}

/** Only html, body and the board itself stand around the 64 levels that a board may have. */
const MAX_OPEN = 100;
class TooMuch extends Error {
  constructor(readonly problem: DesignProblem) {
    super();
  }
}

/**
 * What stands in a table beside its cells goes in front of the table, which is the last one there. Looked for from the
 * start, as the parser does, thousands of them take seconds.
 */
const beforeLast: Pick<typeof tree, 'insertBefore' | 'insertTextBefore'> = {
  insertBefore: (parent, node, next) => {
    parent.childNodes.splice(parent.childNodes.lastIndexOf(next), 0, node);
    node.parentNode = parent;
  },
  insertTextBefore: (parent, text, next) => {
    const before = parent.childNodes[parent.childNodes.lastIndexOf(next) - 1];
    if (before && tree.isTextNode(before)) before.value += text;
    else beforeLast.insertBefore(parent, tree.createTextNode(text), next);
  },
};

/** Stops with the reason as soon as there is one: what is made again and again would fill the memory. */
function parsed(html: string) {
  let open = 0;
  let made = 0;
  let letters = 0;
  return parse(html, {
    sourceCodeLocationInfo: true,
    scriptingEnabled: false,
    treeAdapter: {
      ...tree,
      ...beforeLast,
      createElement: (...given) => {
        made += 1;
        given[2].forEach(({ name, value }) => {
          letters += name.length + value.length;
        });
        if (isMadeAgain(made, letters, html)) throw new TooMuch(MADE_AGAIN);
        return tree.createElement(...given);
      },
      onItemPush: () => {
        open += 1;
        if (open > MAX_OPEN) throw new TooMuch({ code: 'depth' });
      },
      onItemPop: () => {
        open -= 1;
      },
    },
  });
}

/**
 * The boards of a design, and why it cannot be saved. The web app gives the same answer
 * (design/boards.ts); shared/design-board-cases.json holds both to it. A board without a sound id,
 * name or size is only among the problems.
 */
export function readDesign(html: string): { boards: BoardPlace[]; problems: DesignProblem[] } {
  if (html.length > DESIGN_LIMITS.characters)
    return { boards: [], problems: [{ code: 'too-long' }] };
  // With an element left open a parser makes other boards than were written.
  const open = openProblems(html);
  if (open.length) return { boards: [], problems: open };
  let page: Dom.Document;
  try {
    page = parsed(html);
  } catch (error) {
    if (error instanceof TooMuch) return { boards: [], problems: [error.problem] };
    throw error;
  }
  const body = page.childNodes
    .filter(tree.isElementNode)
    .flatMap(element => element.childNodes)
    .find((node): node is Dom.Element => tree.isElementNode(node) && node.tagName === 'body');
  const sections = (body?.childNodes ?? []).filter(isSection);
  const problems = new Map<string, DesignProblem>();
  const add = (code: DesignProblemCode, detail?: string, board?: string) =>
    problems.set(JSON.stringify([code, board, detail]), {
      code,
      ...(board ? { board } : {}),
      ...(detail ? { detail } : {}),
    });

  if (!sections.length) add('no-board');
  if (sections.length > DESIGN_LIMITS.boards) add('too-many', String(sections.length));
  outsideOf(page).forEach(({ code, detail }) => add(code, detail));
  const boards: BoardPlace[] = [];
  const used = new Set<string>();
  sections.forEach((section, index) => {
    const id = valueOf(section, 'id');
    const name = valueOf(section, 'data-name').trim();
    const width = sideOf(valueOf(section, 'data-width'));
    const height = sideOf(valueOf(section, 'data-height'));
    const hasId = DESIGN_ID.test(id);
    const hasName = !!name && name.length <= DESIGN_LIMITS.name;
    const known = hasId ? id : undefined;
    if (!hasId) add('id', `board ${index + 1}`);
    if (used.has(id)) add('same-id', undefined, known);
    if (!hasName) add('name', undefined, known);
    if (!width || !height) add('size', undefined, known);
    if (section.attrs.some(({ name: given }) => given === 'data-remove'))
      add('attribute', 'data-remove', known);
    contentOf(section).forEach(({ code, detail }) => add(code, detail, known));
    if (hasId && !used.has(id) && hasName && width && height) {
      const { startOffset: start, endOffset: end } = section.sourceCodeLocation;
      boards.push({ id, name, width, height, start, end });
    }
    used.add(id);
  });
  return { boards, problems: Array.from(problems.values()) };
}

const { boards: MOST, side, name: NAME_LENGTH, depth: DEPTH, characters } = DESIGN_LIMITS;
const REASONS: Record<DesignProblemCode, (detail: string) => string> = {
  'too-long': () => `more than ${characters} characters`,
  'no-board': () => 'needs at least one <section> board',
  'too-many': count => `${count} boards, at most ${MOST}`,
  outside: what => `${what} stands outside the <section> boards`,
  nested: () => 'a <section> inside a board',
  unclosed: what => `${what} is not closed before the element around it`,
  id: which => `${which} needs an id: a letter, then letters, digits, - or _`,
  'same-id': () => 'two boards have this id',
  name: () => `data-name needs 1 to ${NAME_LENGTH} characters`,
  size: () => `data-width and data-height need whole px from ${side.min} to ${side.max}`,
  tag: tag => `${tag} is not allowed`,
  script: what => `${what}: scripts do not run`,
  address: what => `${what}: only vm-image: and data:image/ addresses, and links to #`,
  attribute: name =>
    name === 'data-remove'
      ? 'a <section> with data-remove must be empty'
      : `attribute ${name} is not allowed`,
  motion: rule => `${rule}: nothing moves on a board`,
  depth: () => `more than ${DEPTH} elements inside one another`,
};
/** An answer behind MCP is cut at 300 characters, with the name of the kind in front of this. */
const MAX_TEXT = 280;

/** For an AI: the first three, in English. */
export const problemsText = (problems: DesignProblem[]) =>
  problems
    .slice(0, 3)
    .map(({ code, board, detail = '' }) => `${board ? `${board}: ` : ''}${REASONS[code](detail)}`)
    .join('. ')
    .slice(0, MAX_TEXT);

/** `put`: complete sections. A known id takes the place of that board, a new one goes to the end. */
export type BoardEdit = { put?: string; remove?: string[]; order?: string[] };
export class DesignEditError extends Error {}

/** Cuts and joins the text itself, so that a board nobody named stays the same to the letter. */
export function editBoards(html: string, { put, remove = [], order }: BoardEdit): string {
  const { boards } = readDesign(html);
  const given = put === undefined ? { boards: [], problems: [] } : readDesign(put);
  if (given.problems.length) throw new DesignEditError(problemsText(given.problems));
  const known = boards.map(({ id }) => id);
  const unknown = remove.find(id => !known.includes(id));
  if (unknown !== undefined)
    throw new DesignEditError(`there is no board ${unknown}, only ${known.join(', ')}`);
  const both = given.boards.find(({ id }) => remove.includes(id));
  if (both) throw new DesignEditError(`${both.id} is both in put and in remove`);

  const texts = new Map(given.boards.map(({ id, start, end }) => [id, put.slice(start, end)]));
  const parts = boards.map(({ id, start, end }, at) => ({
    id,
    text: texts.get(id) ?? html.slice(start, end),
    gap: at + 1 < boards.length ? html.slice(end, boards[at + 1].start) : '\n\n',
  }));
  const added = given.boards
    .filter(({ id }) => !known.includes(id))
    .map(({ id }) => ({ id, text: texts.get(id), gap: '\n\n' }));
  const left = [...parts.filter(({ id }) => !remove.includes(id)), ...added];
  if (!left.length) throw new DesignEditError('a design keeps at least one board');
  const ids = left.map(({ id }) => id);
  const inOneOrder = (names: string[]) => JSON.stringify([...names].sort());
  if (order && inOneOrder(order) !== inOneOrder(ids))
    throw new DesignEditError(`order must name each of these boards once: ${ids.join(', ')}`);
  const sorted = (order ?? ids).map(id => left.find(part => part.id === id).text);
  return [
    html.slice(0, boards[0]?.start ?? 0),
    ...sorted.map((text, at) => text + (at + 1 < left.length ? left[at].gap : '')),
    boards.length ? html.slice(boards[boards.length - 1].end) : '',
  ].join('');
}

const EMPTY = /<section\b([^<>]*)>\s*<\/section\s*>/gi;

/**
 * The design after an AI's answer to an edit: the boards it changed or added, each complete, and an empty
 * section with data-remove for a board to take away. What it does not name stays. When it names all that
 * are left, they stand in its order.
 */
export function answeredBoards(html: string, answer: string): string {
  const remove: string[] = [];
  const written = answer.replace(EMPTY, (section: string, attributes: string) => {
    if (!/\sdata-remove(?=[\s=/]|$)/i.test(attributes)) return section;
    remove.push(/\sid\s*=\s*["']?([\w-]+)/i.exec(attributes)?.[1] ?? '');
    return '';
  });
  if (!written.trim()) return editBoards(html, { remove });
  const given = readDesign(written).boards.map(({ id }) => id);
  const isWhole = readDesign(html).boards.every(
    ({ id }) => given.includes(id) || remove.includes(id),
  );
  return editBoards(html, { put: written, remove, order: isWhole ? given : undefined });
}

export type BoardName = { id: string; name: string };
export type BoardChanges = {
  changed: BoardName[];
  added: BoardName[];
  removed: BoardName[];
  kept: number;
  /** Whether the boards that were there before stand in another order. */
  reordered: boolean;
};

/** What became of each board, from the texts themselves. */
export function boardChanges(before: string, after: string): BoardChanges {
  const read = (html: string) =>
    readDesign(html).boards.map(({ id, name, start, end }) => ({
      id,
      name,
      text: html.slice(start, end),
    }));
  const [old, now] = [read(before), read(after)];
  const named = ({ id, name }: BoardName) => ({ id, name });
  const was = new Map(old.map(({ id, text }) => [id, text]));
  const stays = now.filter(({ id }) => was.has(id));
  const stood = old.filter(({ id }) => stays.some(board => board.id === id));
  const changed = stays.filter(({ id, text }) => was.get(id) !== text);
  return {
    changed: changed.map(named),
    added: now.filter(({ id }) => !was.has(id)).map(named),
    removed: old.filter(({ id }) => !now.some(board => board.id === id)).map(named),
    kept: stays.length - changed.length,
    reordered: stays.map(({ id }) => id).join() !== stood.map(({ id }) => id).join(),
  };
}
