import { xmlEscape } from '../exportFile';
import type { Box } from './edit';
import type { Cell, Fill, Item, Line, Paint, Run, Words } from './measure';

/** One slide of a PowerPoint file, made of what was measured. `media` is told of as rId2, rId3 and so on. */
export type DrawnSlide = {
  kind: 'drawn';
  title: string;
  background: string;
  shapes: string;
  media: { type: 'png' | 'jpeg'; data: Uint8Array }[];
  notes: string;
  hidden: boolean;
};

/** 1920 px are the 13.333 inches of a slide. */
const EMU = 6350;
const emu = (px: number) => Math.round(px * EMU);
/** Hundredths of a point; one px of the slide is half a point. */
const points = (px: number) => Math.round(px * 50);

const colorXml = ({ color, alpha }: Paint) =>
  `<a:srgbClr val="${color}">${alpha < 0.995 ? `<a:alpha val="${Math.round(alpha * 100000)}"/>` : ''}</a:srgbClr>`;

export function fillXml(fill: Fill | null) {
  if (!fill) return '<a:noFill/>';
  if (!('stops' in fill)) return `<a:solidFill>${colorXml(fill)}</a:solidFill>`;
  const stops = fill.stops.map(stop => `<a:gs pos="${Math.round(stop.at * 100000)}">${colorXml(stop)}</a:gs>`).join('');
  // CSS counts from the top, PowerPoint from the left. Both go round like a clock.
  const way =
    fill.angle === null
      ? '<a:path path="circle"><a:fillToRect l="50000" t="50000" r="50000" b="50000"/></a:path>'
      : `<a:lin ang="${(((Math.round(fill.angle - 90) % 360) + 360) % 360) * 60000}" scaled="0"/>`;
  return `<a:gradFill rotWithShape="1"><a:gsLst>${stops}</a:gsLst>${way}</a:gradFill>`;
}

const lineXml = (line: Line | null, tag = 'a:ln') =>
  line
    ? `<${tag} w="${emu(line.width)}"><a:solidFill>${colorXml(line.paint)}</a:solidFill>${
        line.dashed ? '<a:prstDash val="dash"/>' : ''
      }</${tag}>`
    : `<${tag}><a:noFill/></${tag}>`;

const placeXml = ({ x, y, width, height }: Box, turn: number, tag = 'a') =>
  `<${tag}:xfrm${turn ? ` rot="${Math.round((((turn % 360) + 360) % 360) * 60000)}"` : ''}><a:off x="${emu(x)}" y="${emu(
    y,
  )}"/><a:ext cx="${Math.max(1, emu(width))}" cy="${Math.max(1, emu(height))}"/></${tag}:xfrm>`;

function shapeXml({ width, height }: Box, radius: number) {
  const short = Math.min(width, height);
  if (radius < 1) return '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>';
  if (radius >= short / 2 - 0.5 && Math.abs(width - height) < 1) return '<a:prstGeom prst="ellipse"><a:avLst/></a:prstGeom>';
  return `<a:prstGeom prst="roundRect"><a:avLst><a:gd name="adj" fmla="val ${Math.round(
    (Math.min(radius, short / 2) / short) * 100000,
  )}"/></a:avLst></a:prstGeom>`;
}

const runXml = (run: Run) =>
  `<a:r><a:rPr lang="ko-KR" altLang="en-US" sz="${Math.max(100, points(run.size))}" b="${run.bold ? 1 : 0}" i="${
    run.italic ? 1 : 0
  }"${run.underline ? ' u="sng"' : ''}${run.strike ? ' strike="sngStrike"' : ''}${
    run.spacing ? ` spc="${points(run.spacing)}"` : ''
  }><a:solidFill>${colorXml(run)}</a:solidFill>${
    run.font
      ? `<a:latin typeface="${xmlEscape(run.font)}"/><a:ea typeface="${xmlEscape(run.font)}"/><a:cs typeface="${xmlEscape(
          run.font,
        )}"/>`
      : ''
  }</a:rPr><a:t>${xmlEscape(run.text)}</a:t></a:r>`;

const ALIGN = { left: 'l', center: 'ctr', right: 'r' };

function wordsXml({ lines, align, lineHeight }: Words, bullet: string | null = null) {
  const size = Math.max(...lines.flat().map(run => run.size), 1);
  const mark = !bullet
    ? '<a:buNone/>'
    : bullet === '•'
    ? '<a:buFont typeface="Arial"/><a:buChar char="&#8226;"/>'
    : parseInt(bullet, 10) < 1
    ? // The numbers of PowerPoint start at 1.
      `<a:buFont typeface="+mj-lt"/><a:buChar char="${bullet}"/>`
    : `<a:buFont typeface="+mj-lt"/><a:buAutoNum type="arabicPeriod" startAt="${parseInt(bullet, 10)}"/>`;
  const indent = bullet ? ` marL="${emu(size * BULLET_EMS)}" indent="${-emu(size * BULLET_EMS)}"` : '';
  // A line that the text itself ends stays in the paragraph, as it does on the slide.
  return `<a:p><a:pPr algn="${ALIGN[align]}"${indent}><a:lnSpc><a:spcPts val="${points(
    lineHeight,
  )}"/></a:lnSpc><a:spcBef><a:spcPts val="0"/></a:spcBef>${mark}</a:pPr>${lines
    .map(line => line.map(runXml).join(''))
    .join('<a:br><a:rPr lang="ko-KR"/></a:br>')}</a:p>`;
}

const BULLET_EMS = 1.1;

/** Letters come out a little wider in PowerPoint than in a browser: a line must not break because of that. */
function roomy(at: Box, { align, lines }: Words, wraps: boolean, bullet: boolean): Box {
  const size = Math.max(...lines.flat().map(run => run.size), 1);
  const more = wraps ? size * 0.12 : at.width * 0.12 + 20;
  const lead = bullet ? size * BULLET_EMS : 0;
  const before = { left: 0, center: more / 2, right: more }[align];
  return { ...at, x: at.x - before - lead, width: at.width + more + lead };
}

function tableXml(item: Extract<Item, { kind: 'table' }>, id: number) {
  const cellXml = ({ words, fill, edges, padding, middle }: Cell) => {
    const [top, right, bottom, left] = padding;
    const [lnT, lnR, lnB, lnL] = edges;
    return `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/>${wordsXml(words)}</a:txBody><a:tcPr marL="${emu(left)}" marR="${emu(
      // As with a text of its own, a word must not break for want of a little room.
      right * 0.5,
    )}" marT="${emu(top * 0.8)}" marB="${emu(bottom * 0.8)}" anchor="${middle ? 'ctr' : 't'}">${lineXml(
      lnL,
      'a:lnL',
    )}${lineXml(lnR, 'a:lnR')}${lineXml(lnT, 'a:lnT')}${lineXml(lnB, 'a:lnB')}${fillXml(fill)}</a:tcPr></a:tc>`;
  };
  return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Table ${id}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>${placeXml(
    item.at,
    0,
    'p',
  )}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr/><a:tblGrid>${item.columns
    .map(width => `<a:gridCol w="${emu(width)}"/>`)
    .join('')}</a:tblGrid>${item.rows
    .map(row => `<a:tr h="${emu(row.height)}">${row.cells.map(cellXml).join('')}</a:tr>`)
    .join('')}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
}

function dataOf(url: string) {
  const [, type, text] = /^data:image\/(png|jpeg);base64,(.*)$/.exec(url) as RegExpExecArray;
  return { type: type as 'png' | 'jpeg', data: Uint8Array.from(atob(text), letter => letter.charCodeAt(0)) };
}

export function drawnSlide({
  background,
  items,
}: {
  background: Fill;
  items: Item[];
}): Pick<DrawnSlide, 'kind' | 'background' | 'shapes' | 'media'> {
  const media: DrawnSlide['media'] = [];
  const known = new Map<string, number>();
  const shapes = items.map((item, index) => {
    const id = index + 2;
    if (item.kind === 'table') return tableXml(item, id);
    if (item.kind === 'image') {
      if (!known.has(item.url)) {
        media.push(dataOf(item.url));
        known.set(item.url, media.length + 1);
      }
      return `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="Picture ${id}" descr="${xmlEscape(
        item.alt,
      )}"/><p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr><p:blipFill><a:blip r:embed="rId${known.get(
        item.url,
      )}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr>${placeXml(item.at, item.turn)}${shapeXml(
        item.at,
        item.radius,
      )}</p:spPr></p:pic>`;
    }
    if (item.kind === 'box') {
      const { line, shadow } = item;
      // A border of CSS lies inside its box, one of PowerPoint on the edge.
      const inset = line ? line.width / 2 : 0;
      const at = {
        x: item.at.x + inset,
        y: item.at.y + inset,
        width: Math.max(1, item.at.width - 2 * inset),
        height: Math.max(1, item.at.height - 2 * inset),
      };
      const cast = shadow
        ? `<a:effectLst><a:outerShdw blurRad="${emu(shadow.blur)}" dist="${emu(
            Math.hypot(shadow.x, shadow.y),
          )}" dir="${Math.round(
            (((Math.atan2(shadow.y, shadow.x) * 180) / Math.PI + 360) % 360) * 60000,
          )}" algn="ctr" rotWithShape="0">${colorXml(shadow)}</a:outerShdw></a:effectLst>`
        : '';
      return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Shape ${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr>${placeXml(
        at,
        item.turn,
      )}${shapeXml(at, Math.max(0, item.radius - inset))}${fillXml(item.fill)}${lineXml(
        line,
      )}${cast}</p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="ko-KR"/></a:p></p:txBody></p:sp>`;
    }
    const name = item.title ? 'Title' : 'Text';
    return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name} ${id}"/><p:cNvSpPr${
      item.title ? '><a:spLocks noGrp="1"/></p:cNvSpPr>' : ' txBox="1"/>'
    }<p:nvPr>${item.title ? '<p:ph type="title"/>' : ''}</p:nvPr></p:nvSpPr><p:spPr>${placeXml(
      roomy(item.at, item.words, item.wraps, !!item.bullet),
      item.turn,
    )}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr><p:txBody><a:bodyPr wrap="${
      item.wraps ? 'square' : 'none'
    }" lIns="0" tIns="0" rIns="0" bIns="0" anchor="ctr"><a:noAutofit/></a:bodyPr><a:lstStyle/>${wordsXml(
      item.words,
      item.bullet,
    )}</p:txBody></p:sp>`;
  });
  return { kind: 'drawn', background: fillXml(background), shapes: shapes.join(''), media };
}
