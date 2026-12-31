import { strToU8, zipSync } from 'fflate';
import { BODY, columnWidths, Run, safeAddress } from './artifactSlides';
import { XML_HEAD, xmlEscape } from './exportFile';
import type { MarkdownTree } from './parseMarkdown';
import { imageAt, ShownImages } from './shownImages';

export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const OPEN = 'http://schemas.openxmlformats.org';
const W = `${OPEN}/wordprocessingml/2006/main`;
const R = `${OPEN}/officeDocument/2006/relationships`;
const PKG_REL = `${OPEN}/package/2006/relationships`;
const DRAWING = `${OPEN}/drawingml/2006`;
const NAMES = `xmlns:w="${W}" xmlns:r="${R}" xmlns:wp="${DRAWING}/wordprocessingDrawing" xmlns:a="${DRAWING}/main" xmlns:pic="${DRAWING}/picture"`;
const OFFICE = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

/** A4 with 2.5 cm margins: text is 9,026 twips, 451 points, 697 points high. */
const TEXT_TWIPS = 9026;
const PAGE_HEIGHT = 697;
const EMU = 12700;
const TWIPS_PER_POINT = 20;
/** A picture's pixels at the 96 per inch of a screen. */
const POINTS_PER_PIXEL = 0.75;
/** One level of indent, in twips. */
const INDENT = 720;
const QUOTE_INDENT = 360;
/** At each side of a table cell's text, in twips. */
const CELL_MARGIN = 108;
/** 1 and 2 are the styles and the numbers; 3 and 4 the settings and the footnotes. */
const FIRST_LINK_ID = 5;
const BULLETS = ['•', '◦', '▪'];
const DECIMAL = 4;
/** Deeper lists would indent their text off the line, one letter to a line. */
const MAX_DEPTH = 8;
const SIGNATURES = { png: [0x89, 0x50, 0x4e, 0x47], jpeg: [0xff, 0xd8, 0xff] };

type Style = Omit<Run, 'text'>;
/** A picture at its own size in points. Each place that shows it scales it to fit. */
type Picture = { rId: string; width: number; height: number; alt: string };
type Inline = Run | { note: number } | { picture: Picture };
type Node = MarkdownTree['children'][number] | MarkdownTree;
type Element = Extract<Node, { type: 'element' }>;
type Align = 'left' | 'center' | 'right';
type Rel = { id: string; type: string; target: string; external?: boolean };
type List = { ordered: boolean; abstract: number; start: number };
type Ctx = {
  images: ShownImages;
  /** Footnote bodies by label. */
  notes: Map<string, Element>;
  footnotes: string[];
  /** A footnote is not written inside another one. */
  inNote: boolean;
  rels: Rel[];
  links: Map<string, string>;
  /** Pictures by address, so one that is shown twice is stored once. */
  pictures: Map<string, Omit<Picture, 'alt'>>;
  media: { name: string; bytes: Uint8Array }[];
  lists: List[];
  drawings: number;
};
type Place = { depth: number; quote: boolean; mark?: { numId: number } };

const isText = (piece: Inline): piece is Run => 'text' in piece;
const tagOf = (node: Node) => (node.type === 'element' ? node.tagName : '');
const childrenOf = (node: Node): Node[] => ('children' in node ? (node.children as Node[]) : []);
const find = (node: Node, tag: string): Element[] =>
  childrenOf(node).flatMap(child => (child.type === 'element' && child.tagName === tag ? [child] : find(child, tag)));
const textOf = (pieces: Inline[]) =>
  pieces
    .filter(isText)
    .map(piece => piece.text)
    .join('');

const MARKS: Record<string, Partial<Style>> = {
  strong: { bold: true },
  em: { italic: true },
  del: { strike: true },
  code: { code: true },
};

/** The text a line keeps: the spaces at its ends are only how it was written. */
function trimmed(pieces: Inline[]): Inline[] {
  const copy = pieces.map(piece => (isText(piece) ? { ...piece } : piece));
  const first = copy[0];
  const last = copy[copy.length - 1];
  if (first && isText(first) && !first.code) first.text = first.text.trimStart();
  if (last && isText(last) && !last.code) last.text = last.text.trimEnd();
  return copy.filter(piece => !isText(piece) || piece.text !== '');
}

/** A picture's size in points, from the header of a PNG or JPEG. Undefined for anything else. */
function dimensionsOf(bytes: Uint8Array, type: 'png' | 'jpeg'): [number, number] | undefined {
  // A picture whose bytes are another type would have its size read from the wrong place.
  if (SIGNATURES[type].some((byte, index) => bytes[index] !== byte)) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (type === 'png') return bytes.length >= 24 ? [view.getUint32(16), view.getUint32(20)] : undefined;
  let at = 2;
  while (at + 9 < bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1];
    // Fill bytes come before a marker.
    if (marker === 0xff) at += 1;
    else if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return [view.getUint16(at + 7), view.getUint16(at + 5)];
    else at += 2 + view.getUint16(at + 2);
  }
  return undefined;
}

function addRel(ctx: Ctx, type: string, target: string, external = false) {
  const id = `rId${ctx.rels.length + FIRST_LINK_ID}`;
  ctx.rels.push({ id, type, target, external });
  return id;
}

function linkId(ctx: Ctx, href: string) {
  let id = ctx.links.get(href);
  if (!id) {
    id = addRel(ctx, `${R}/hyperlink`, href, true);
    ctx.links.set(href, id);
  }
  return id;
}

/** Stores a picture the page can draw. Undefined for one Word cannot draw, such as WebP. */
function pictureFor(url: string, alt: string, ctx: Ctx): Picture | undefined {
  const known = ctx.pictures.get(url);
  if (known) return { ...known, alt };
  const [, type, base64] = /^data:image\/(png|jpeg);base64,(.*)$/.exec(url) ?? [];
  if (!type) return undefined;
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(base64), letter => letter.charCodeAt(0));
  } catch {
    return undefined;
  }
  const size = dimensionsOf(bytes, type as 'png' | 'jpeg');
  if (!size || size.includes(0)) return undefined;
  const name = `image${ctx.media.length + 1}.${type}`;
  ctx.media.push({ name, bytes });
  const rId = addRel(ctx, `${R}/image`, `media/${name}`);
  const [width, height] = size.map(pixels => pixels * POINTS_PER_PIXEL);
  const picture = { rId, width, height };
  ctx.pictures.set(url, picture);
  return { ...picture, alt };
}

function pictureOf(src: string, alt: string, ctx: Ctx, style: Style): Inline[] {
  const url = imageAt(src, ctx.images);
  if (url) {
    const picture = pictureFor(url, alt, ctx);
    // A picture Word cannot draw is written as its description.
    return picture ? [{ picture }] : alt ? [{ text: alt, ...style }] : [];
  }
  // The page shows a picture from elsewhere as a link to it.
  if (src.startsWith('vm-image:')) return alt ? [{ text: alt, ...style }] : [];
  const href = safeAddress(src);
  const text = alt || src;
  return text ? [{ text, ...style, ...(href && { href }) }] : [];
}

/** A footnote reference becomes Word's own. Its body is written once for each reference. */
function noteOf(node: Element, ctx: Ctx, style: Style): Inline[] {
  const label = String(node.properties.href ?? '').replace(/^#user-content-fn-/, '');
  const body = ctx.notes.get(label);
  if (!body || ctx.inNote) return childrenOf(node).flatMap(child => inlineOf(child, ctx, style));
  ctx.inNote = true;
  const runs = trimmed(childrenOf(body).flatMap(child => inlineOf(child, ctx)));
  ctx.inNote = false;
  const id = ctx.footnotes.length + 1;
  ctx.footnotes.push(
    `<w:footnote w:id="${id}"><w:p><w:pPr><w:pStyle w:val="FootnoteText"/></w:pPr><w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteRef/></w:r><w:r><w:t xml:space="preserve"> </w:t></w:r>${inlineXml(
      runs,
      ctx,
    )}</w:p></w:footnote>`,
  );
  return [{ note: id }];
}

function inlineOf(node: Node, ctx: Ctx, style: Style = {}): Inline[] {
  if (node.type === 'text' || node.type === 'raw') {
    // A line break in the text is a space on the page, except in code.
    const text = style.code ? node.value : node.value.replace(/\s*\n\s*/g, ' ');
    return text ? [{ text, ...style }] : [];
  }
  if (node.type !== 'element') return childrenOf(node).flatMap(child => inlineOf(child, ctx, style));
  const { tagName, properties } = node;
  if (tagName === 'br') return [{ text: '\n', ...style }];
  if (tagName === 'input') return [{ text: properties.checked ? '☑' : '☐', ...style }];
  if (tagName === 'img') return pictureOf(String(properties.src ?? ''), String(properties.alt ?? ''), ctx, style);
  if (tagName === 'a' && 'dataFootnoteBackref' in properties) return [];
  if (tagName === 'a' && 'dataFootnoteRef' in properties) return noteOf(node, ctx, style);
  const href = tagName === 'a' ? safeAddress(properties.href) : undefined;
  return childrenOf(node).flatMap(child => inlineOf(child, ctx, { ...style, ...MARKS[tagName], ...(href && { href }) }));
}

const runProps = (piece: Run) => {
  const props = [
    piece.href && '<w:rStyle w:val="Hyperlink"/>',
    piece.code && '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/>',
    piece.bold && '<w:b/>',
    piece.italic && '<w:i/>',
    piece.strike && '<w:strike/>',
  ]
    .filter(Boolean)
    .join('');
  return props ? `<w:rPr>${props}</w:rPr>` : '';
};

const drawing = ({ rId, width, height, alt }: Picture, id: number, room: number) => {
  const scale = Math.min(1, room / TWIPS_PER_POINT / width, PAGE_HEIGHT / height);
  const cx = Math.round(width * scale * EMU);
  const cy = Math.round(height * scale * EMU);
  const descr = xmlEscape(alt);
  const name = `Picture ${id}`;
  return `<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${id}" name="${name}" descr="${descr}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic><a:graphicData uri="${DRAWING}/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="${name}" descr="${descr}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rId}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
};

/** `room` is the width of the line in twips. */
function inlineXml(pieces: Inline[], ctx: Ctx, room = TEXT_TWIPS): string {
  return pieces
    .map(piece => {
      if (!isText(piece)) {
        if ('note' in piece)
          return `<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="${piece.note}"/></w:r>`;
        ctx.drawings += 1;
        return drawing(piece.picture, ctx.drawings, room);
      }
      const text = piece.text
        .split('\n')
        .map(line => `<w:t xml:space="preserve">${xmlEscape(line)}</w:t>`)
        .join('<w:br/>');
      const run = `<w:r>${runProps(piece)}${text}</w:r>`;
      return piece.href ? `<w:hyperlink r:id="${linkId(ctx, piece.href)}" w:history="1">${run}</w:hyperlink>` : run;
    })
    .join('');
}

type ParagraphOptions = {
  style?: string;
  depth?: number;
  mark?: { numId: number };
  rule?: boolean;
  jc?: Align;
  /** The width of the page or cell the paragraph stands in, in twips. */
  width?: number;
};

function paragraphXml(
  pieces: Inline[],
  ctx: Ctx,
  { style, depth = 0, mark, rule, jc, width = TEXT_TWIPS }: ParagraphOptions = {},
) {
  // Word takes the order of these from its schema, so it is kept as it is.
  const props = [
    style && `<w:pStyle w:val="${style}"/>`,
    mark && `<w:numPr><w:ilvl w:val="0"/><w:numId w:val="${mark.numId}"/></w:numPr>`,
    rule && '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="BFBFBF"/></w:pBdr>',
    (depth > 0 || mark) && `<w:ind w:left="${INDENT * depth}"${mark ? ' w:hanging="360"' : ''}/>`,
    jc && `<w:jc w:val="${jc}"/>`,
  ]
    .filter(Boolean)
    .join('');
  // An indent of the paragraph's own takes the place of its style's.
  const indent = depth > 0 || mark ? INDENT * depth : style === 'Quote' ? QUOTE_INDENT : 0;
  return `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ''}${inlineXml(pieces, ctx, width - indent)}</w:p>`;
}

function tableXml(node: Element, ctx: Ctx, depth: number): string {
  const rows = find(node, 'tr').map(row =>
    childrenOf(row).filter((cell): cell is Element => cell.type === 'element' && /^t[hd]$/.test(cell.tagName)),
  );
  const [head = [], ...body] = rows;
  const columns = head.length;
  if (!columns) return '';
  const cellsOf = (row: Element[], bold = false) =>
    Array.from({ length: columns }, (_, column) =>
      trimmed(row[column] ? childrenOf(row[column]).flatMap(child => inlineOf(child, ctx, bold ? { bold } : {})) : []),
    );
  const heads = cellsOf(head, true);
  const bodies = body.map(row => cellsOf(row));
  const aligns = head.map(cell => {
    const { align } = cell.properties;
    return (align === 'center' || align === 'right' ? align : 'left') as Align;
  });
  const room = TEXT_TWIPS - INDENT * depth;
  const widths = columnWidths({
    head: heads.map(cell => cell.filter(isText)),
    rows: bodies.map(row => row.map(cell => cell.filter(isText))),
  }).map(width => Math.round((width / BODY.width) * room));
  const row = (cells: Inline[][], header: boolean) =>
    `<w:tr>${header ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}${cells
      .map(
        (pieces, column) =>
          `<w:tc><w:tcPr><w:tcW w:w="${widths[column]}" w:type="dxa"/></w:tcPr>${paragraphXml(pieces, ctx, {
            jc: aligns[column],
            width: Math.max(1, widths[column] - 2 * CELL_MARGIN),
          })}</w:tc>`,
      )
      .join('')}</w:tr>`;
  const indent = depth ? `<w:tblInd w:w="${INDENT * depth}" w:type="dxa"/>` : '';
  const total = widths.reduce((sum, width) => sum + width, 0);
  return `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/><w:tblW w:w="${total}" w:type="dxa"/>${indent}<w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid>${widths
    .map(width => `<w:gridCol w:w="${width}"/>`)
    .join('')}</w:tblGrid>${row(heads, true)}${bodies.map(cells => row(cells, false)).join('')}</w:tbl>`;
}

function listOf(node: Element, ctx: Ctx, place: Place): string[] {
  const ordered = node.tagName === 'ol';
  const start = Number(node.properties.start ?? 1);
  // Every list has a number of its own, so that a new one starts again, and a bullet's glyph follows its depth.
  ctx.lists.push({
    ordered,
    abstract: ordered ? DECIMAL : 1 + (place.depth % BULLETS.length),
    start: Number.isInteger(start) ? start : 1,
  });
  const numId = ctx.lists.length;
  return childrenOf(node)
    .filter((item): item is Element => item.type === 'element' && item.tagName === 'li')
    .flatMap(item => {
      // A task has its box where a bullet would be.
      const task = [item.properties.className].flat().includes('task-list-item');
      return blocksOf(childrenOf(item), ctx, {
        depth: Math.min(place.depth + 1, MAX_DEPTH),
        quote: place.quote,
        mark: task ? undefined : { numId },
      });
    });
}

const BLOCK = /^(?:p|h[1-6]|blockquote|pre|table|hr|ul|ol|section|div)$/;

/** The blocks of a list of nodes. A list item's first paragraph carries its number, or stands alone when it has no text. */
function blocksOf(nodes: Node[], ctx: Ctx, place: Place): string[] {
  const out: string[] = [];
  let mark = place.mark;
  let loose: Inline[] = [];
  const para = (pieces: Inline[], style?: string, rule = false) => {
    const numbered = mark;
    mark = undefined;
    out.push(
      paragraphXml(pieces, ctx, {
        style: numbered ? 'ListParagraph' : style ?? (place.quote ? 'Quote' : undefined),
        depth: place.depth,
        mark: numbered,
        rule,
      }),
    );
  };
  const flush = () => {
    const runs = trimmed(loose);
    loose = [];
    if (runs.length) para(runs);
  };
  // Blocks other than a paragraph end the text before them, and an item that starts with one has no words to number.
  const before = () => {
    flush();
    if (mark) para([]);
  };
  for (const node of nodes) {
    const tag = tagOf(node);
    if (!BLOCK.test(tag)) {
      loose.push(...inlineOf(node, ctx));
      continue;
    }
    if (node.type !== 'element') continue;
    if ('dataFootnotes' in node.properties) continue;
    if (tag === 'p') {
      flush();
      const runs = trimmed(childrenOf(node).flatMap(child => inlineOf(child, ctx)));
      if (runs.length) para(runs);
      continue;
    }
    before();
    if (/^h[1-6]$/.test(tag))
      out.push(
        paragraphXml(trimmed(childrenOf(node).flatMap(child => inlineOf(child, ctx))), ctx, {
          style: `Heading${tag[1]}`,
          depth: place.depth,
        }),
      );
    else if (tag === 'blockquote') out.push(...blocksOf(childrenOf(node), ctx, { ...place, quote: true, mark: undefined }));
    else if (tag === 'pre') {
      const text = textOf(inlineOf(node, ctx, { code: true })).replace(/\n$/, '');
      for (const line of text.split('\n'))
        out.push(paragraphXml(line ? [{ text: line, code: true }] : [], ctx, { style: 'Code', depth: place.depth }));
    } else if (tag === 'table') {
      out.push(tableXml(node, ctx, place.depth), paragraphXml([], ctx));
    } else if (tag === 'hr') out.push(paragraphXml([], ctx, { depth: place.depth, rule: true }));
    else if (tag === 'ul' || tag === 'ol') out.push(...listOf(node, ctx, place));
    else out.push(...blocksOf(childrenOf(node), ctx, { ...place, mark: undefined }));
  }
  flush();
  if (mark) para([]);
  return out;
}

function notesOf(tree: MarkdownTree) {
  const notes = new Map<string, Element>();
  for (const section of find(tree, 'section'))
    if ('dataFootnotes' in section.properties)
      for (const item of find(section, 'li')) notes.set(String(item.properties.id).replace(/^user-content-fn-/, ''), item);
  return notes;
}

const relationships = (items: Rel[]) =>
  `<Relationships xmlns="${PKG_REL}">${items
    .map(
      ({ id, type, target, external }) =>
        `<Relationship Id="${id}" Type="${type}" Target="${xmlEscape(target)}"${external ? ' TargetMode="External"' : ''}/>`,
    )
    .join('')}</Relationships>`;

const BASE_RELS: Rel[] = [
  { id: 'rId1', type: `${R}/styles`, target: 'styles.xml' },
  { id: 'rId2', type: `${R}/numbering`, target: 'numbering.xml' },
  { id: 'rId3', type: `${R}/settings`, target: 'settings.xml' },
  { id: 'rId4', type: `${R}/footnotes`, target: 'footnotes.xml' },
];

const CONTENT_TYPES = `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/><Override PartName="/word/document.xml" ContentType="${OFFICE}.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${OFFICE}.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="${OFFICE}.numbering+xml"/><Override PartName="/word/settings.xml" ContentType="${OFFICE}.settings+xml"/><Override PartName="/word/footnotes.xml" ContentType="${OFFICE}.footnotes+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`;

const FONT = 'Malgun Gothic';
const HEADINGS = [32, 26, 22, 20, 18, 18]
  .map(
    (size, index) =>
      `<w:style w:type="paragraph" w:styleId="Heading${index + 1}"><w:name w:val="heading ${
        index + 1
      }"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/><w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="${
        index ? 240 : 360
      }" w:after="120"/><w:outlineLvl w:val="${index}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${size * 2}"/><w:szCs w:val="${
        size * 2
      }"/></w:rPr></w:style>`,
  )
  .join('');
const BORDER = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
  .map(side => `<w:${side} w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/>`)
  .join('');
const STYLES = `<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${FONT}" w:eastAsia="${FONT}" w:hAnsi="${FONT}" w:cs="${FONT}"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="ko-KR" w:eastAsia="ko-KR" w:bidi="ar-SA"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="160" w:line="312" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style><w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/><w:unhideWhenUsed/></w:style><w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:uiPriority w:val="99"/><w:semiHidden/><w:unhideWhenUsed/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="${CELL_MARGIN}" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="${CELL_MARGIN}" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style><w:style w:type="table" w:styleId="TableGrid"><w:name w:val="Table Grid"/><w:basedOn w:val="TableNormal"/><w:uiPriority w:val="39"/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:tblPr><w:tblBorders>${BORDER}</w:tblBorders></w:tblPr></w:style><w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="10"/><w:qFormat/><w:pPr><w:spacing w:after="240" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:b/><w:sz w:val="48"/><w:szCs w:val="48"/></w:rPr></w:style>${HEADINGS}<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="29"/><w:qFormat/><w:pPr><w:pBdr><w:left w:val="single" w:sz="18" w:space="8" w:color="BFBFBF"/></w:pBdr><w:spacing w:before="120" w:after="120"/><w:ind w:left="${QUOTE_INDENT}"/></w:pPr><w:rPr><w:color w:val="595959"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F2F2F2"/><w:spacing w:after="0" w:line="264" w:lineRule="auto"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/><w:sz w:val="20"/><w:szCs w:val="20"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:uiPriority w:val="34"/><w:qFormat/><w:pPr><w:spacing w:after="60"/><w:ind w:left="720"/></w:pPr></w:style><w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:basedOn w:val="DefaultParagraphFont"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/><w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr></w:style><w:style w:type="paragraph" w:styleId="FootnoteText"><w:name w:val="footnote text"/><w:basedOn w:val="Normal"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:sz w:val="18"/><w:szCs w:val="18"/></w:rPr></w:style><w:style w:type="character" w:styleId="FootnoteReference"><w:name w:val="footnote reference"/><w:basedOn w:val="DefaultParagraphFont"/><w:uiPriority w:val="99"/><w:unhideWhenUsed/><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style></w:styles>`;

const SETTINGS = `<w:settings xmlns:w="${W}"><w:defaultTabStop w:val="720"/><w:characterSpacingControl w:val="doNotCompress"/><w:footnotePr><w:footnote w:id="-1"/><w:footnote w:id="0"/></w:footnotePr><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat><w:themeFontLang w:val="ko-KR" w:eastAsia="ko-KR"/><w:decimalSymbol w:val="."/><w:listSeparator w:val=","/></w:settings>`;

const SEPARATORS = `<w:footnote w:type="separator" w:id="-1"><w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>`;

const numbering = (lists: List[]) => {
  const abstract = (id: number, format: string, glyph: string) =>
    `<w:abstractNum w:abstractNumId="${id}"><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${glyph}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${INDENT}" w:hanging="360"/></w:pPr></w:lvl></w:abstractNum>`;
  const abstracts = [
    ...BULLETS.map((glyph, index) => abstract(index + 1, 'bullet', glyph)),
    abstract(DECIMAL, 'decimal', '%1.'),
  ].join('');
  // Each ordered list starts at its own number, so the lists do not go on from each other.
  const nums = lists
    .map(
      (list, index) =>
        `<w:num w:numId="${index + 1}"><w:abstractNumId w:val="${list.abstract}"/>${
          list.ordered ? `<w:lvlOverride w:ilvl="0"><w:startOverride w:val="${list.start}"/></w:lvlOverride>` : ''
        }</w:num>`,
    )
    .join('');
  return `<w:numbering xmlns:w="${W}">${abstracts}${nums}</w:numbering>`;
};

/** Relations of the file as a whole and of the document. */
const ROOT_RELS: Rel[] = [
  { id: 'rId1', type: `${R}/officeDocument`, target: 'word/document.xml' },
  { id: 'rId2', type: `${PKG_REL}/metadata/core-properties`, target: 'docProps/core.xml' },
];

/** Lands in the file as the page is: A4, with the same margins as the text of a page. */
const SECTION =
  '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="708" w:footer="708" w:gutter="0"/><w:cols w:space="708"/><w:docGrid w:linePitch="360"/></w:sectPr>';

/** A document as a Word file. `tree` is its parsed text; the title stands first when the text does not start with a top heading, as on the page. */
export function wordFile(tree: MarkdownTree, { title, images }: { title: string; images: ShownImages }) {
  const ctx: Ctx = {
    images,
    notes: notesOf(tree),
    footnotes: [],
    inNote: false,
    rels: [],
    links: new Map(),
    pictures: new Map(),
    media: [],
    lists: [],
    drawings: 0,
  };
  const first = tree.children.find(node => node.type !== 'text' || node.value.trim());
  const titled = first?.type === 'element' && first.tagName === 'h1';
  const head = title && !titled ? [paragraphXml([{ text: title }], ctx, { style: 'Title' })] : [];
  const body = [...head, ...blocksOf(tree.children, ctx, { depth: 0, quote: false })];
  const files: Record<string, string | Uint8Array> = {
    '[Content_Types].xml': CONTENT_TYPES,
    '_rels/.rels': relationships(ROOT_RELS),
    'docProps/core.xml': `<cp:coreProperties xmlns:cp="${OPEN}/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${xmlEscape(
      title,
    )}</dc:title><dc:language>ko-KR</dc:language></cp:coreProperties>`,
    'word/document.xml': `<w:document ${NAMES}><w:body>${body.join('') || '<w:p/>'}${SECTION}</w:body></w:document>`,
    'word/_rels/document.xml.rels': relationships([...BASE_RELS, ...ctx.rels]),
    'word/_rels/footnotes.xml.rels': relationships(ctx.rels),
    'word/styles.xml': STYLES,
    'word/numbering.xml': numbering(ctx.lists),
    'word/settings.xml': SETTINGS,
    'word/footnotes.xml': `<w:footnotes ${NAMES}>${SEPARATORS}${ctx.footnotes.join('')}</w:footnotes>`,
    ...Object.fromEntries(ctx.media.map(({ name, bytes }) => [`word/media/${name}`, bytes])),
  };
  return zipSync(
    Object.fromEntries(
      Object.entries(files).map(([name, file]) => [name, typeof file === 'string' ? strToU8(XML_HEAD + file) : file]),
    ),
  );
}
