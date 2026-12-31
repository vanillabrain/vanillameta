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

export const DESIGN_TAGS =
  'a abbr address article aside b bdi bdo blockquote br caption cite code col colgroup dd del dfn div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hgroup hr i img ins kbd li main mark nav ol p pre q rp rt ruby s samp section small span strong style sub sup table tbody td tfoot th thead time tr u ul var wbr ' +
  'svg g path rect circle ellipse line polyline polygon text tspan textPath defs linearGradient radialGradient stop clipPath mask pattern marker symbol use title desc filter feBlend feColorMatrix feComposite feDropShadow feFlood feGaussianBlur feMerge feMergeNode feOffset image ' +
  'button input label form fieldset legend select option optgroup textarea';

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
const LINKS = ['href', 'xlink:href', 'action', 'formaction', 'ping'];
/** The attributes that are read as CSS. */
const STYLED =
  'style fill stroke filter clip-path mask marker marker-start marker-mid marker-end cursor'.split(
    ' ',
  );
const NAME = /^((xlink|xml|xmlns):)?[A-Za-z_\u00c0-\uffff][\w.\u00b7-\uffff-]*$/;
const shown = (text: string) => text.trim().replace(/\s+/g, ' ').slice(0, 40);

/** What a style sheet, or the text of a style attribute, holds that a board cannot have. */
export function cssProblems(css: string): FoundProblem[] {
  const found: FoundProblem[] = [];
  const plain = css
    .replace(/\/\*[\s\S]*?(\*\/|$)/g, ' ')
    // "\75rl(" is "url(" too.
    .replace(/\\0{0,4}([46][1-9a-f]|[57][0-9a])\s?/gi, (_, code) =>
      String.fromCharCode(parseInt(code, 16)),
    )
    .replace(/\\([g-z])/gi, '$1');
  for (const [, code, name] of [
    ['', 'address', 'import'],
    ['', 'address', 'font-face'],
    ['', 'motion', '(-webkit-|-moz-|-o-)?keyframes'],
  ] as [string, DesignProblemCode, string][]) {
    const rule = new RegExp(`@${name}(?![\\w-])`, 'i').exec(plain);
    if (rule) found.push({ code, detail: rule[0] });
  }
  const addresses = /url\(\s*(?:"((?:[^"\\]|\\[\s\S])*)"|'((?:[^'\\]|\\[\s\S])*)'|([^)]*))/gi;
  for (const [, double, single, bare] of Array.from(plain.matchAll(addresses))) {
    const address = (double ?? single ?? bare).trim();
    if (!address.startsWith('#') && !PICTURE.test(address))
      found.push({ code: 'address', detail: `url(${shown(address)})` });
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
  return STYLED.includes(name) ? cssProblems(value) : [];
}

const withoutText = (html: string) =>
  html.replace(/<!--[\s\S]*?(-->|$)|<(style|textarea)[\s>/][\s\S]*?(<\/\2[\s>/]|$)/gi, '');
/** A parser closes what was left open, and would then put one board into another without a word. */
export function isUnclosed(html: string) {
  const text = withoutText(html);
  const count = (tag: RegExp) => (text.match(tag) ?? []).length;
  return count(/<section[\s>/]/gi) !== count(/<\/section[\s>/]/gi);
}
