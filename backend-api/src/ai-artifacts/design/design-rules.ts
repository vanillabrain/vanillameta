/**
 * What a design may hold. design/rules.ts in the web app has the same values, because neither package can import the other when it
 * runs; design/rules.test.ts in the web app compares them. Nothing is imported here.
 */
export const DESIGN_LIMITS = {
  characters: 200_000,
  boards: 20,
  side: { min: 40, max: 8000 },
  name: 80,
  depth: 64,
};

const SVG_TAGS =
  'svg g path rect circle ellipse line polyline polygon text tspan textPath defs linearGradient radialGradient stop clipPath mask pattern marker symbol use title desc filter feBlend feColorMatrix feComposite feDropShadow feFlood feGaussianBlur feMerge feMergeNode feOffset image';
export const DESIGN_TAGS =
  'a abbr address article aside b bdi bdo blockquote br caption cite code col colgroup dd del dfn div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hgroup hr i img ins kbd li main mark nav ol p pre q rp rt ruby s samp section small span strong style sub sup table tbody td tfoot th thead time tr u ul var wbr ' +
  `${SVG_TAGS} ` +
  'button input label form fieldset legend select option optgroup textarea';

export const DESIGN_ID = /^[A-Za-z][\w-]{0,39}$/;

/** Free Korean fonts besides Pretendard, all under OFL-1.1 without a reserved name. */
export const DESIGN_FONTS: { family: string; name: string; weights: number[]; use: string }[] = [
  { family: 'Black Han Sans', name: '검은고딕', weights: [400], use: 'a heavy headline' },
  { family: 'Do Hyeon', name: '도현', weights: [400], use: 'a strong headline like a shop sign' },
  { family: 'Jua', name: '주아', weights: [400], use: 'round and friendly' },
  { family: 'Gowun Batang', name: '고운바탕', weights: [400, 700], use: 'a calm serif' },
  { family: 'Gaegu', name: '개구', weights: [400, 700], use: 'handwriting' },
];

export type DesignProblemCode =
  | 'too-long'
  | 'no-board'
  | 'too-many'
  | 'outside'
  | 'nested'
  | 'unclosed'
  | 'id'
  | 'same-id'
  | 'name'
  | 'size'
  | 'tag'
  | 'script'
  | 'address'
  | 'attribute'
  | 'motion'
  | 'depth';
export type DesignProblem = { code: DesignProblemCode; board?: string; detail?: string };

export type FoundProblem = { code: DesignProblemCode; detail: string };

const PICTURE = /^(vm-image:[0-9a-f]{16}|data:image\/(png|jpeg|webp|gif|svg\+xml)[;,])/i;
/** A drawing that is written into an address, with what says how, and its text. */
const DRAWING = /^data:image\/svg\+xml([^,]*),([\s\S]*)$/i;
/** What draws again in such a drawing, or can hide it: nothing counts there how much. */
const AGAIN = /<([^\s<>/]*:)?(use|feImage|foreignObject)[\s/>]|<!ENTITY|svg\+xml/i;
function drawsInside(address: string) {
  const [, kind, written = ''] = DRAWING.exec(address.replace(/[\t\n\r]/g, '')) ?? [];
  if (!written) return false;
  let text = written.replace(/%([0-9a-f]{2})/gi, (_, code: string) =>
    String.fromCharCode(parseInt(code, 16)),
  );
  try {
    if (/;\s*base64\s*$/i.test(kind)) text = atob(text.split('#')[0]);
  } catch {
    // No browser draws it either.
    return false;
  }
  // The other half of each letter in UTF-16 is empty.
  // eslint-disable-next-line no-control-regex
  const plain = text
    .replace(/\u0000/g, '')
    .replace(/&#(x?)([0-9a-f]+);/gi, (_, hex: string, code: string) =>
      String.fromCharCode(parseInt(code, hex ? 16 : 10)),
    );
  return AGAIN.test(plain);
}
const DRAWN_INSIDE: FoundProblem = {
  code: 'tag',
  detail: 'a <use>, <feImage>, <foreignObject>, <!ENTITY> or another svg in a data: svg',
};
const LINKS = ['href', 'xlink:href', 'action', 'formaction', 'ping'];
/** The attributes that are read as CSS. */
const STYLED =
  'style fill stroke filter clip-path mask marker marker-start marker-mid marker-end cursor'.split(
    ' ',
  );
const NAME = /^((xlink|xml|xmlns):)?[A-Za-z_\u00c0-\uffff][\w.\u00b7-\uffff-]*$/;
const shown = (text: string) => text.trim().replace(/\s+/g, ' ').slice(0, 40);

/** A comment, a text, a name with the sign that makes it a rule or a function, or a bracket. */
const CSS_PART =
  /\/\*[\s\S]*?(?:\*\/|$)|("|')((?:\\(?:\r\n|[\s\S])|(?!\1)[^\\\n\r\f])*)\1?|(@?)((?:[\w\u0080-\uffff-]|\\(?:[0-9a-f]{1,6}(?:\r\n|[ \t\n\r\f])?|[^0-9a-f\n\r\f]))+)(\(?)|[()]/gi;
/** The address in url(…) when it has no quotes, up to the bracket. */
const BARE_ADDRESS = /[ \t\n\r\f]*(?!["' \t\n\r\f])((?:\\[\s\S]|[^\\)])*)\)?/;
/** What these are given as a text is an address. */
const LOADING = /^(-\w+-)?(url|src|image|image-set|cross-fade)$/;
/** "\75rl(" is "url(" too. */
const unescaped = (css: string) =>
  css.replace(
    /\\(?:([0-9a-f]{1,6})(?:\r\n|[ \t\n\r\f])?|(\r\n|[\s\S]))/gi,
    (_, code: string, letter: string) => {
      if (!code) return letter.replace(/[\r\n\f]/g, '');
      return String.fromCodePoint(Math.min(parseInt(code, 16) || 0xfffd, 0x10ffff));
    },
  );

/** What a style sheet, or the text of a style attribute, holds that a board cannot have. */
export function cssProblems(css: string): FoundProblem[] {
  const found: FoundProblem[] = [];
  /** For each bracket that is open here: the function that takes a text for an address, or ''. */
  const open: string[] = [];
  const check = (loader: string, written: string) => {
    const address = unescaped(written).trim();
    if (!address.startsWith('#') && !PICTURE.test(address))
      found.push({ code: 'address', detail: `${loader}(${shown(address)})` });
    if (drawsInside(address)) found.push(DRAWN_INSIDE);
  };
  const parts = new RegExp(CSS_PART);
  const bare = sticky(BARE_ADDRESS);
  for (let part = parts.exec(css); part; part = parts.exec(css)) {
    const [all, quote, text, at, name, bracket] = part;
    if (quote) {
      const around = open[open.length - 1];
      if (around) check(around, text);
      continue;
    }
    if (all === ')') open.pop();
    if (all === '(') open.push('');
    if (!name) continue;
    const word = lower(unescaped(name));
    if (at && /^(import|font-face)$/.test(word))
      found.push({ code: 'address', detail: `@${word}` });
    if (at && /^(-\w+-)?keyframes$/.test(word)) found.push({ code: 'motion', detail: `@${word}` });
    if (!bracket) continue;
    const address = word === 'url' ? taken(bare, css, parts.lastIndex) : null;
    if (address) {
      check(word, address[1]);
      parts.lastIndex = bare.lastIndex;
    } else open.push(LOADING.test(word) ? word : '');
  }
  return found;
}

/** What is wrong with one attribute. `tag` and `name` are in lower case. */
export function attributeProblems(tag: string, name: string, value: string): FoundProblem[] {
  const address = value.trim();
  if (name.startsWith('on')) return [{ code: 'script', detail: name }];
  // A browser skips spaces and control characters in front of and inside the scheme.
  // eslint-disable-next-line no-control-regex
  if (/^javascript:/i.test(value.slice(0, 200).replace(/[\u0000-\u0020]/g, '')))
    return [{ code: 'script', detail: `${name}="javascript:"` }];
  if (!NAME.test(name)) return [{ code: 'attribute', detail: shown(name) }];
  const isRefused =
    name === 'src'
      ? !PICTURE.test(address)
      : LINKS.includes(name)
      ? !!address && !address.startsWith('#') && !(tag === 'image' && PICTURE.test(address))
      : ['srcset', 'srcdoc', 'background'].includes(name);
  if (isRefused) return [{ code: 'address', detail: `${name}="${shown(address)}"` }];
  if ((name === 'src' || LINKS.includes(name)) && drawsInside(address)) return [DRAWN_INSIDE];
  return STYLED.includes(name) ? cssProblems(value) : [];
}

/** Far more than a drawing needs. Ten <use> of ten <use> and so on hold a browser up for minutes. */
const MOST_DRAWN_AGAIN = 5000;
/** An element in the order of the text. `uses`: the address in a <use>. */
export type DrawnPart = { depth: number; id: string | null; uses: string | null };
const PLAIN_USE = /^#[^\s%\u0000-\u001f\u007f-\u009f]{1,200}$/;
/** Whether browsers may read the address in a <use> in another way than it is written, so that a count would be wrong. */
export const isUncounted = (uses: string | null) =>
  !!uses && uses.trim().startsWith('#') && !PLAIN_USE.test(uses);
/** Whether the <use> elements of one board draw too much again. `parts`: all of its elements. */
export function drawsTooMuch(parts: DrawnPart[]): boolean {
  if (!parts.some(({ uses }) => uses)) return false;
  if (parts.some(({ uses }) => isUncounted(uses))) return true;
  const places = new Map<string, number>();
  parts.forEach(({ id }, at) => {
    if (id && !places.has(id)) places.set(id, at);
  });
  const targets = parts.map(({ uses }) => (uses ? places.get(uses.slice(1)) : undefined));
  // Each element stands here once; the rest is drawn again.
  let left = MOST_DRAWN_AGAIN + parts.length;
  const open = [0];
  while (open.length) {
    const from = open.pop();
    for (let at = from; at === from || parts[at]?.depth > parts[from].depth; at += 1) {
      left -= 1;
      if (left < 0) return true;
      if (targets[at] !== undefined) open.push(targets[at]);
    }
  }
  return false;
}
/** What is said of such a board. */
export const DRAWN_AGAIN: FoundProblem = {
  code: 'tag',
  detail: `a <use> that draws more than ${MOST_DRAWN_AGAIN} elements again, or with another address than # and a plain name`,
};

const words = (text: string) => new Set(text.toLowerCase().split(' '));
const ALLOWED = words(DESIGN_TAGS);
const IN_SVG = words(`${SVG_TAGS} a style`);
const IN_SELECT = words('option optgroup hr');
const NAMED = { svg: 'an <svg>', select: 'a <select>' };
const VOID = words(
  'area base basefont bgsound br col embed frame hr image img input keygen link meta param source track wbr',
);
/** The end tag of these may be left out before the end of what they stand in. */
const OPTIONAL = words('dd dt li optgroup option p rb rp rt rtc');
/** The same for the parts of a table. In the place of another end tag a parser passes over that tag. */
const PARTS: Record<string, Set<string>> = {
  table: words('caption colgroup tbody td tfoot th thead tr'),
  tbody: words('td th tr'),
  thead: words('td th tr'),
  tfoot: words('td th tr'),
  tr: words('td th'),
};
const mayStay = (name: string) => OPTIONAL.has(name) || PARTS.table.has(name);
/** Left open, a parser makes these again in what comes after them, also in the next board. */
const FORMATTING = words('a b big code em font i nobr s small strike strong tt u');
const RAW = words('iframe noembed noframes script style textarea title xmp');
/** A parser counts them once, wherever they stand. */
const PAGE = words('html head body');

/** A formatting tag that a paragraph cuts off is made again, with all its attributes, in every paragraph after it. */
export const isMadeAgain = (elements: number, attributeLetters: number, html: string) =>
  (elements > 100 && elements > html.length / 2) || attributeLetters > html.length * 4;
export const MADE_AGAIN: FoundProblem = {
  code: 'tag',
  detail: 'a <b> or <i> in a <p> around many other <p>',
};

/** The parser on the server compares each attribute with all before it, which takes seconds on thousands. */
const MOST_ATTRIBUTES = 200;

/** What a parser reads as a comment starts so. */
const COMMENTS = words('<!-- <! <? </');
const START = /<(?:!--|[!?/]|[a-z])/gi;
/** Matches only at the place it is given; the web app is built for a target without /…/y. */
const sticky = ({ source }: RegExp) => new RegExp(source, 'y');
const NAME_PART = sticky(/[^\t\n\f\r />]*/);
const BETWEEN = sticky(/[\t\n\f\r /]*/);
const ATTRIBUTE = sticky(/(=?[^\t\n\f\r />=]*)([\t\n\f\r ]*=[\t\n\f\r ]*)?/);
const VALUE = sticky(/"[^"]*"|'[^']*'|(?!["'])[^\t\n\f\r >]*/);
const lower = (text: string) => text.replace(/[A-Z]+/g, letters => letters.toLowerCase());
const taken = (pattern: RegExp, html: string, at: number) => {
  pattern.lastIndex = at;
  return pattern.exec(html);
};
/** Whether a text that a parser does not read as tags goes from one board into the next. */
const reachesOn = (text: string) => {
  const end = text.search(/<\/section/i);
  return end >= 0 && /<section/i.test(text.slice(end));
};

/** One tag as a parser reads it, from its name on: a > in quotes does not end it. `end` is -1 when nothing does. */
function tagAt(html: string, from: number) {
  const name = lower(taken(NAME_PART, html, from)[0]);
  const tag = { name, id: '', isClosed: false, isQuoteOpen: false, attributes: 0, end: -1 };
  let hasId = false;
  let at = from + name.length;
  while (at < html.length) {
    const gap = taken(BETWEEN, html, at)[0];
    at += gap.length;
    if (html[at] === '>') return { ...tag, isClosed: gap.endsWith('/'), end: at + 1 };
    const attribute = taken(ATTRIBUTE, html, at);
    at += attribute[0].length;
    tag.attributes += 1;
    if (tag.attributes > MOST_ATTRIBUTES) return tag;
    if (!attribute[2]) continue;
    const value = taken(VALUE, html, at)?.[0];
    if (value === undefined) return { ...tag, isQuoteOpen: true };
    at += value.length;
    tag.isQuoteOpen ||= reachesOn(value);
    if (!hasId && lower(attribute[1]) === 'id') {
      hasId = true;
      tag.id = value.replace(/^["']|["']$/g, '');
    }
  }
  return tag;
}

/**
 * The first element of each board that is left open. A parser closes it somewhere without a word, and then
 * a board can swallow or change the boards after it. Both packages read the text itself, because a
 * browser does not tell where a tag stood.
 */
export function openProblems(html: string): DesignProblem[] {
  const found = new Map<string | undefined, DesignProblem>();
  const open: { name: string; board?: string; inside: '' | keyof typeof NAMED }[] = [];
  const count = new Map<string, number>();
  const top = () => open[open.length - 1];
  const report = (detail: string, code: DesignProblemCode = 'unclosed', board = top()?.board) => {
    if (!found.has(board)) found.set(board, { code, ...(board ? { board } : {}), detail });
  };
  const close = () => {
    const last = open.pop();
    count.set(last.name, count.get(last.name) - 1);
    return last;
  };
  let at = 0;
  let onPage = 0;
  /** Passes over text that holds no tags, up to `mark`. */
  const skip = (mark: RegExp, from: number, what: string) => {
    const end = taken(mark, html, from);
    const text = html.slice(from, end ? end.index : undefined);
    const isInComment = COMMENTS.has(what) && text.includes('<!--');
    if (!end || reachesOn(text) || isInComment) report(what);
    at = end ? mark.lastIndex : html.length;
  };

  for (let next = taken(START, html, at); next; next = taken(START, html, at)) {
    const { index } = next;
    const { inside = '' } = top() ?? {};
    const isEnd = next[0] === '</';
    const nameAt = index + (isEnd ? 2 : 1);
    if (next[0] === '<!--') {
      if (/^-?>/.test(html.slice(index + 4, index + 6))) at = html.indexOf('>', index) + 1;
      else skip(/--!?>/g, index + 4, '<!--');
      continue;
    }
    if (!/[a-z]/i.test(html[nameAt] ?? '')) {
      const isData = inside === 'svg' && html.startsWith('<![CDATA[', index);
      skip(isData ? /\]\]>/g : />/g, nameAt, isData ? '<![CDATA[' : next[0]);
      continue;
    }
    const tag = tagAt(html, nameAt);
    const { name } = tag;
    // Those of every <body> go to the one there is.
    if (PAGE.has(name)) {
      onPage += tag.attributes;
      tag.attributes = onPage;
    }
    if (tag.attributes > MOST_ATTRIBUTES)
      return [{ code: 'attribute', detail: `number ${tag.attributes} on one <${name}>` }];
    if (tag.isQuoteOpen) report(`a quote in <${name}>`);
    else if (tag.end < 0) report(html.slice(index, nameAt + name.length));
    if (tag.end < 0) break;
    at = tag.end;
    if (PAGE.has(name)) continue;
    // It takes the place of the whole page, or of nothing: that depends on the boards before it.
    if (name === 'frameset') report('<frameset>', 'tag');
    if (isEnd) {
      if (!count.get(name)) {
        if (name === 'section') report('</section>', 'outside');
        else if (inside && /^(p|br)$/.test(name)) report(`</${name}> in ${NAMED[inside]}`, 'tag');
        continue;
      }
      const { board } = top();
      let left = '';
      while (top().name !== name) {
        const over = close().name;
        const isLeftOut = PARTS[name]?.has(over) || (OPTIONAL.has(over) && !FORMATTING.has(name));
        // An open <table> says more than the open <td> in it.
        if (!isLeftOut && (!left || mayStay(left))) left = over;
      }
      close();
      if (left) report(`<${left}>`, 'unclosed', board);
      continue;
    }
    if (inside === 'svg' && ALLOWED.has(name) && !IN_SVG.has(name))
      report(`<${name}> in ${NAMED.svg}`, 'tag');
    if (inside === 'select' && !IN_SELECT.has(name)) report(`<${name}> in ${NAMED.select}`, 'tag');
    const isForeign = inside === 'svg' || name === 'svg';
    if (isForeign ? tag.isClosed : VOID.has(name)) continue;
    const board =
      top()?.board ?? (name === 'section' && DESIGN_ID.test(tag.id) ? tag.id : undefined);
    const holds = name === 'svg' || name === 'select' ? name : ALLOWED.has(name) ? inside : '';
    open.push({ name, board, inside: holds });
    count.set(name, (count.get(name) ?? 0) + 1);
    if (!isForeign && RAW.has(name)) {
      skip(new RegExp(`(?=</${name}[\\t\\n\\f\\r />])`, 'gi'), at, `<${name}>`);
      if (at === html.length) break;
    }
  }
  while (open.length) {
    if (!mayStay(top().name)) report(`<${top().name}>`);
    close();
  }
  return Array.from(found.values());
}
