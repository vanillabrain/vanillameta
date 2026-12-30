import { strToU8, zipSync } from 'fflate';
import { AiArtifactDetail } from '@/api/aiArtifactService';
import { chartSchema, COLORS, LABELLED_BARS } from './chartOption';
import { Grid } from './artifactDraft';
import { excelFile, excelTable } from './artifactExcel';
import {
  BODY,
  CELL,
  columnWidths,
  documentSlides,
  ems,
  GAP,
  INDENT,
  Line,
  LINE_HEIGHT,
  Run,
  SIZE,
  Slide,
} from './artifactSlides';
import { XML_HEAD, xmlEscape } from './exportFile';
import type { MarkdownTree } from './parseMarkdown';
import type { DrawnSlide } from './slides/slideXml';

export const PPTX_MIME = 'application/vnd.openxmlformats-officedocument.presentationml.presentation';

type Chart = ReturnType<typeof chartSchema.parse>;
type AnySlide = Slide | DrawnSlide | { kind: 'chart'; title: string; chart: Chart; category: string };

const OPEN_XML = 'http://schemas.openxmlformats.org';
const DRAWING = `${OPEN_XML}/drawingml/2006`;
const LINKS = `${OPEN_XML}/officeDocument/2006/relationships`;
const PACKAGE = `${OPEN_XML}/package/2006`;
const NAMES = `xmlns:a="${DRAWING}/main" xmlns:r="${LINKS}" xmlns:p="${OPEN_XML}/presentationml/2006/main"`;
const OFFICE = 'application/vnd.openxmlformats-officedocument';

/** Points to the unit of the file. */
const emu = (points: number) => Math.round(points * 12700);
const box = (x: number, y: number, width: number, height: number, tag = 'a') =>
  `<${tag}:xfrm><a:off x="${emu(x)}" y="${emu(y)}"/><a:ext cx="${emu(width)}" cy="${emu(height)}"/></${tag}:xfrm>`;
const LEFT = (960 - BODY.width) / 2;
const TITLE = { top: 28, height: 72 };
const BODY_TOP = 110;

const relations = (items: { type: string; target: string; outside?: boolean }[]) =>
  `<Relationships xmlns="${PACKAGE}/relationships">${items
    .map(
      ({ type, target, outside }, index) =>
        `<Relationship Id="rId${index + 1}" Type="${LINKS}/${type}" Target="${xmlEscape(target)}"${
          outside ? ' TargetMode="External"' : ''
        }/>`,
    )
    .join('')}</Relationships>`;

const solid = (color: string) => `<a:solidFill><a:schemeClr val="${color}"/></a:solidFill>`;
const rgb = (color: string) => `<a:solidFill><a:srgbClr val="${color.slice(1).toUpperCase()}"/></a:solidFill>`;

/** Keeps the addresses of one slide. The first relation of a slide is its layout. */
type Addresses = string[];

function runXml(run: Run, size: number, addresses: Addresses, more: { bold?: boolean; color?: string } = {}) {
  let link = '';
  if (run.href) {
    if (!addresses.includes(run.href)) addresses.push(run.href);
    link = `<a:hlinkClick r:id="rId${addresses.indexOf(run.href) + 2}"/>`;
  }
  const style = `<a:rPr lang="ko-KR" altLang="en-US" sz="${size * 100}"${run.bold || more.bold ? ' b="1"' : ''}${
    run.italic ? ' i="1"' : ''
  }${run.strike ? ' strike="sngStrike"' : ''}>${more.color ? solid(more.color) : ''}${
    run.code ? '<a:latin typeface="Consolas"/>' : ''
  }${link}</a:rPr>`;
  return run.text
    .split('\n')
    .map(text => (text ? `<a:r>${style}<a:t>${xmlEscape(text)}</a:t></a:r>` : ''))
    .join(`<a:br>${style.replace(link, '')}</a:br>`);
}

function lineXml(line: Line, addresses: Addresses) {
  const marked = line.kind === 'bullet' || line.kind === 'number';
  // PowerPoint counts from 1 to 32767. Any other number is written as text.
  const counted = line.number !== undefined && line.number >= 1 && line.number <= 32767;
  const runs = line.kind === 'number' && !counted ? [{ text: `${line.number}. ` }, ...line.runs] : line.runs;
  const mark =
    line.kind === 'bullet'
      ? '<a:buFont typeface="Arial"/><a:buChar char="&#8226;"/>'
      : counted
      ? `<a:buFont typeface="+mj-lt"/><a:buAutoNum type="arabicPeriod" startAt="${Math.min(
          32767,
          Math.max(1, line.number ?? 1),
        )}"/>`
      : '<a:buNone/>';
  const size = SIZE[line.kind];
  const more = {
    bold: line.kind === 'heading',
    ...(line.kind === 'quote' && { color: 'tx2' }),
  };
  return `<a:p><a:pPr marL="${emu(INDENT * (line.level + (marked ? 1 : 0)))}" indent="${
    marked ? -emu(INDENT) : 0
  }"><a:spcAft><a:spcPts val="${line.kind === 'code' ? 0 : GAP * 100}"/></a:spcAft>${mark}</a:pPr>${runs
    .map(run => runXml(run, size, addresses, more))
    .join('')}<a:endParaRPr lang="ko-KR" altLang="en-US" sz="${size * 100}"/></a:p>`;
}

/** A long title gets smaller letters, so it stays above the text. */
const titleSize = (title: string, sizes: number[], height: number) =>
  sizes.find(size => Math.ceil((ems(title) * size) / BODY.width) * size * LINE_HEIGHT <= height) ?? sizes[sizes.length - 1];

const titleXml = (title: string, cover: boolean) => {
  const size = cover ? titleSize(title, [40, 32, 24, 16, 10], 200) : titleSize(title, [28, 22, 16, 12, 8], TITLE.height);
  return `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="${
    cover ? 'ctrTitle' : 'title'
  }"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p>${runXml(
    { text: title },
    size,
    [],
  )}</a:p></p:txBody></p:sp>`;
};

const frameXml = (name: string, height: number, uri: string, graphic: string) =>
  `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="3" name="${name}"/><p:cNvGraphicFramePr>${
    name === 'Table' ? '<a:graphicFrameLocks noGrp="1"/>' : ''
  }</p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>${box(
    LEFT,
    BODY_TOP,
    BODY.width,
    height,
    'p',
  )}<a:graphic><a:graphicData uri="${DRAWING}/${uri}">${graphic}</a:graphicData></a:graphic></p:graphicFrame>`;

function tableXml(slide: Extract<Slide, { kind: 'table' }>, addresses: Addresses) {
  const widths = columnWidths(slide);
  const height = CELL.size * LINE_HEIGHT + 2 * CELL.padding;
  const algn = { left: 'l', center: 'ctr', right: 'r' };
  const none = ['lnL', 'lnR', 'lnT'].map(side => `<a:${side} w="0"><a:noFill/></a:${side}>`).join('');
  const row = (cells: Run[][], head: boolean) =>
    `<a:tr h="${emu(height)}">${widths
      .map(
        (_, column) =>
          `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p><a:pPr algn="${algn[slide.align[column]]}"/>${(cells[column] ?? [])
            .map(run => runXml(run, CELL.size, addresses, { bold: head, color: run.href ? undefined : 'tx1' }))
            .join('')}<a:endParaRPr lang="ko-KR" altLang="en-US" sz="${
            CELL.size * 100
          }"/></a:p></a:txBody><a:tcPr marL="${emu(CELL.padding)}" marR="${emu(CELL.padding)}" marT="${emu(
            CELL.padding,
          )}" marB="${emu(CELL.padding)}">${none}<a:lnB w="9525">${rgb('#d0d5dd')}</a:lnB>${
            head ? solid('bg2') : '<a:noFill/>'
          }</a:tcPr></a:tc>`,
      )
      .join('')}</a:tr>`;
  return frameXml(
    'Table',
    height * (slide.rows.length + 1),
    'table',
    `<a:tbl><a:tblPr firstRow="1"/><a:tblGrid>${widths
      .map(width => `<a:gridCol w="${emu(width)}"/>`)
      .join('')}</a:tblGrid>${row(slide.head, true)}${slide.rows.map(cells => row(cells, false)).join('')}</a:tbl>`,
  );
}

const TREE_START =
  '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
const LAYOUT = { cover: 1, text: 2, table: 3, chart: 3 };

function drawnFiles(slide: DrawnSlide, number: number, notesNumber: number | null) {
  const { background, shapes, media, hidden, notes } = slide;
  const files: Record<string, string | Uint8Array> = {};
  media.forEach(({ type, data }, index) => {
    files[`ppt/media/slide${number}-${index + 1}.${type}`] = data;
  });
  files[`ppt/slides/slide${number}.xml`] = `<p:sld ${NAMES}${
    hidden ? ' show="0"' : ''
  }><p:cSld><p:bg><p:bgPr>${background}<a:effectLst/></p:bgPr></p:bg><p:spTree>${TREE_START}${shapes}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
  files[`ppt/slides/_rels/slide${number}.xml.rels`] = relations([
    { type: 'slideLayout', target: `../slideLayouts/slideLayout${LAYOUT.table}.xml` },
    ...media.map(({ type }, index) => ({ type: 'image', target: `../media/slide${number}-${index + 1}.${type}` })),
    ...(notesNumber ? [{ type: 'notesSlide', target: `../notesSlides/notesSlide${notesNumber}.xml` }] : []),
  ]);
  if (notesNumber) {
    files[
      `ppt/notesSlides/notesSlide${notesNumber}.xml`
    ] = `<p:notes ${NAMES}><p:cSld><p:spTree>${TREE_START}<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg"/></p:nvPr></p:nvSpPr><p:spPr/></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/>${notes
      .split('\n')
      .map(line => `<a:p>${line ? `<a:r><a:rPr lang="ko-KR"/><a:t>${xmlEscape(line)}</a:t></a:r>` : ''}</a:p>`)
      .join('')}</p:txBody></p:sp></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:notes>`;
    files[`ppt/notesSlides/_rels/notesSlide${notesNumber}.xml.rels`] = relations([
      { type: 'notesMaster', target: '../notesMasters/notesMaster1.xml' },
      { type: 'slide', target: `../slides/slide${number}.xml` },
    ]);
  }
  return files;
}

function slideFiles(slide: Exclude<AnySlide, DrawnSlide>, number: number, chartNumber: number) {
  const addresses: Addresses = [];
  let body = '';
  if (slide.kind === 'text')
    body = `<p:sp><p:nvSpPr><p:cNvPr id="3" name="Text 2"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" idx="1"/></p:nvPr></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr><a:normAutofit/></a:bodyPr><a:lstStyle/>${slide.lines
      .map(line => lineXml(line, addresses))
      .join('')}</p:txBody></p:sp>`;
  if (slide.kind === 'table') body = tableXml(slide, addresses);
  if (slide.kind === 'chart')
    body = frameXml('Chart', BODY.height, 'chart', `<c:chart xmlns:c="${DRAWING}/chart" r:id="rId2"/>`);
  return {
    [`ppt/slides/slide${number}.xml`]: `<p:sld ${NAMES}><p:cSld><p:spTree>${TREE_START}${titleXml(
      slide.title,
      slide.kind === 'cover',
    )}${body}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`,
    [`ppt/slides/_rels/slide${number}.xml.rels`]: relations([
      { type: 'slideLayout', target: `../slideLayouts/slideLayout${LAYOUT[slide.kind]}.xml` },
      ...(slide.kind === 'chart' ? [{ type: 'chart', target: `../charts/chart${chartNumber}.xml` }] : []),
      ...addresses.map(target => ({ type: 'hyperlink', target, outside: true })),
    ]),
  };
}

const letter = (column: number) => String.fromCharCode(65 + column);
const chartText = (size: number, color = 'tx2') =>
  `<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${size * 100}">${solid(
    color,
  )}</a:defRPr></a:pPr><a:endParaRPr lang="ko-KR"/></a:p></c:txPr>`;

/** A chart PowerPoint can edit: it reads the numbers here and opens the workbook next to it to change them. */
function chartXml({ chartType, labels, series }: Chart) {
  const pie = chartType === 'pie';
  const bars = chartType === 'bar';
  const whole = series.every(item => item.data.every(Number.isInteger));
  const format = whole ? '#,##0' : 'General';
  const last = labels.length + 1;
  const only = series.length === 1;
  const points = (values: (string | number)[]) =>
    `<c:ptCount val="${values.length}"/>${values
      .map((value, index) => `<c:pt idx="${index}"><c:v>${xmlEscape(String(value))}</c:v></c:pt>`)
      .join('')}`;
  const labelled = pie || (bars && only && labels.length <= LABELLED_BARS);
  const shownLabels = labelled
    ? `<c:dLbls><c:numFmt formatCode="${
        pie ? '0.0%' : format
      }" sourceLinked="0"/><c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>${chartText(
        12,
        'tx1',
      )}<c:dLblPos val="outEnd"/><c:showLegendKey val="0"/><c:showVal val="${
        pie ? 0 : 1
      }"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="${
        pie ? 1 : 0
      }"/><c:showBubbleSize val="0"/></c:dLbls>`
    : '';
  const seriesXml = series
    .map((item, index) => {
      const color = COLORS[index % COLORS.length];
      const column = letter(index + 1);
      const line = `<a:ln w="28575" cap="rnd">${rgb(color)}<a:round/></a:ln>`;
      const look = {
        bar: `<c:spPr>${rgb(color)}</c:spPr><c:invertIfNegative val="0"/>`,
        line: `<c:spPr>${line}</c:spPr><c:marker><c:symbol val="circle"/><c:size val="6"/><c:spPr>${rgb(
          color,
        )}</c:spPr></c:marker>`,
        area: `<c:spPr><a:solidFill><a:srgbClr val="${color
          .slice(1)
          .toUpperCase()}"><a:alpha val="30000"/></a:srgbClr></a:solidFill>${line}</c:spPr>`,
        pie: labels
          .map(
            (_, point) =>
              `<c:dPt><c:idx val="${point}"/><c:bubble3D val="0"/><c:spPr>${rgb(
                COLORS[point % COLORS.length],
              )}<a:ln w="19050">${solid('bg1')}</a:ln></c:spPr></c:dPt>`,
          )
          .join(''),
      }[chartType];
      return `<c:ser><c:idx val="${index}"/><c:order val="${index}"/><c:tx><c:strRef><c:f>Sheet1!$${column}$1</c:f><c:strCache>${points(
        [item.name],
      )}</c:strCache></c:strRef></c:tx>${look}${shownLabels}<c:cat><c:strRef><c:f>Sheet1!$A$2:$A$${last}</c:f><c:strCache>${points(
        labels,
      )}</c:strCache></c:strRef></c:cat><c:val><c:numRef><c:f>Sheet1!$${column}$2:$${column}$${last}</c:f><c:numCache><c:formatCode>${format}</c:formatCode>${points(
        item.data,
      )}</c:numCache></c:numRef></c:val>${chartType === 'line' ? '<c:smooth val="0"/>' : ''}</c:ser>`;
    })
    .join('');
  const ids = '<c:axId val="111111111"/><c:axId val="222222222"/>';
  const plot = {
    bar: `<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:varyColors val="0"/>${seriesXml}<c:gapWidth val="80"/>${ids}</c:barChart>`,
    line: `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${seriesXml}<c:marker val="1"/>${ids}</c:lineChart>`,
    area: `<c:areaChart><c:grouping val="standard"/><c:varyColors val="0"/>${seriesXml}${ids}</c:areaChart>`,
    pie: `<c:pieChart><c:varyColors val="1"/>${seriesXml}<c:firstSliceAng val="0"/></c:pieChart>`,
  }[chartType];
  const quiet = (color: string) => `<a:ln w="9525">${rgb(color)}</a:ln>`;
  const axes = pie
    ? ''
    : `<c:catAx><c:axId val="111111111"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/><c:numFmt formatCode="General" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="low"/><c:spPr>${quiet(
        '#d0d5dd',
      )}</c:spPr>${chartText(
        12,
      )}<c:crossAx val="222222222"/><c:crosses val="autoZero"/><c:auto val="0"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx><c:valAx><c:axId val="222222222"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/><c:majorGridlines><c:spPr>${quiet(
        '#eaecf0',
      )}</c:spPr></c:majorGridlines><c:numFmt formatCode="${format}" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:spPr><a:ln><a:noFill/></a:ln></c:spPr>${chartText(
        12,
      )}<c:crossAx val="111111111"/><c:crosses val="autoZero"/><c:crossBetween val="${
        bars ? 'between' : 'midCat'
      }"/></c:valAx>`;
  // One series needs no legend, so its name stands above the chart.
  const heading = only
    ? `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="1400" b="0"/></a:pPr><a:r><a:rPr lang="ko-KR" sz="1400" b="0">${solid(
        'tx2',
      )}</a:rPr><a:t>${xmlEscape(series[0].name)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>`
    : '';
  const legend =
    pie || !only ? `<c:legend><c:legendPos val="${pie ? 'r' : 't'}"/><c:overlay val="0"/>${chartText(12)}</c:legend>` : '';
  return `<c:chartSpace xmlns:c="${DRAWING}/chart" xmlns:a="${DRAWING}/main" xmlns:r="${LINKS}"><c:roundedCorners val="0"/><c:chart>${heading}<c:autoTitleDeleted val="${
    only ? 0 : 1
  }"/><c:plotArea><c:layout/>${plot}${axes}</c:plotArea>${legend}<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart><c:externalData r:id="rId1"><c:autoUpdate val="0"/></c:externalData></c:chartSpace>`;
}

const FONT = 'Malgun Gothic';
const color = (name: string, value: string) => `<a:${name}><a:srgbClr val="${value}"/></a:${name}>`;
const fonts = (name: string) =>
  `<a:${name}><a:latin typeface="${FONT}"/><a:ea typeface="${FONT}"/><a:cs typeface=""/></a:${name}>`;
const themeFill = '<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
const THEME = `<a:theme xmlns:a="${DRAWING}/main" name="VanillaMeta"><a:themeElements><a:clrScheme name="VanillaMeta">${color(
  'dk1',
  '182230',
)}${color('lt1', 'FFFFFF')}${color('dk2', '667085')}${color('lt2', 'F2F4F7')}${COLORS.slice(0, 6)
  .map((value, index) => color(`accent${index + 1}`, value.slice(1).toUpperCase()))
  .join('')}${color('hlink', '4F46E5')}${color('folHlink', '4F46E5')}</a:clrScheme><a:fontScheme name="VanillaMeta">${fonts(
  'majorFont',
)}${fonts('minorFont')}</a:fontScheme><a:fmtScheme name="VanillaMeta"><a:fillStyleLst>${themeFill.repeat(
  3,
)}</a:fillStyleLst><a:lnStyleLst>${`<a:ln w="9525">${themeFill}</a:ln>`.repeat(
  3,
)}</a:lnStyleLst><a:effectStyleLst>${'<a:effectStyle><a:effectLst/></a:effectStyle>'.repeat(
  3,
)}</a:effectStyleLst><a:bgFillStyleLst>${themeFill.repeat(3)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;

const placeholder = (id: number, name: string, type: string, position: string, anchor: string) =>
  `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph ${type}/></p:nvPr></p:nvSpPr><p:spPr>${position}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr lIns="0" tIns="0" rIns="0" bIns="0" anchor="${anchor}"><a:normAutofit/></a:bodyPr><a:lstStyle/><a:p><a:r><a:rPr lang="ko-KR"/><a:t>${name}</a:t></a:r></a:p></p:txBody></p:sp>`;
const titlePlace = placeholder(2, 'Title', 'type="title"', box(LEFT, TITLE.top, BODY.width, TITLE.height), 'ctr');
const bodyPlace = placeholder(3, 'Text', 'type="body" idx="1"', box(LEFT, BODY_TOP, BODY.width, BODY.height), 't');
const coverPlace = placeholder(2, 'Title', 'type="ctrTitle"', box(LEFT, 170, BODY.width, 200), 'ctr');

const layout = (type: string, name: string, places: string) =>
  `<p:sldLayout ${NAMES} type="${type}" preserve="1"><p:cSld name="${name}"><p:spTree>${TREE_START}${places}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;
const level = (size: number, bold: boolean) =>
  `<a:lvl1pPr algn="l"><a:buNone/><a:defRPr sz="${size * 100}"${bold ? ' b="1"' : ''}>${solid(
    'tx1',
  )}<a:latin typeface="+mn-lt"/><a:ea typeface="+mn-ea"/></a:defRPr></a:lvl1pPr>`;
const MASTER = `<p:sldMaster ${NAMES}><p:cSld><p:bg><p:bgPr>${solid(
  'bg1',
)}<a:effectLst/></p:bgPr></p:bg><p:spTree>${TREE_START}${titlePlace}${bodyPlace}</p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst>${[
  1, 2, 3,
]
  .map(number => `<p:sldLayoutId id="${2147483648 + number}" r:id="rId${number}"/>`)
  .join('')}</p:sldLayoutIdLst><p:txStyles><p:titleStyle>${level(28, true)}</p:titleStyle><p:bodyStyle>${level(
  SIZE.text,
  false,
)}</p:bodyStyle><p:otherStyle>${level(SIZE.text, false)}</p:otherStyle></p:txStyles></p:sldMaster>`;

/** In inches of a page: the picture of the slide above its notes. */
const NOTES_MASTER = `<p:notesMaster ${NAMES}><p:cSld><p:bg><p:bgPr>${solid(
  'bg1',
)}<a:effectLst/></p:bgPr></p:bg><p:spTree>${TREE_START}<p:sp><p:nvSpPr><p:cNvPr id="2" name="Slide"/><p:cNvSpPr><a:spLocks noGrp="1" noRot="1" noChangeAspect="1"/></p:cNvSpPr><p:nvPr><p:ph type="sldImg" idx="2"/></p:nvPr></p:nvSpPr><p:spPr>${box(
  54,
  54,
  432,
  243,
)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:sp><p:sp><p:nvSpPr><p:cNvPr id="3" name="Notes"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="body" sz="quarter" idx="3"/></p:nvPr></p:nvSpPr><p:spPr>${box(
  54,
  324,
  432,
  342,
)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:endParaRPr lang="ko-KR"/></a:p></p:txBody></p:sp></p:spTree></p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:notesStyle>${level(
  12,
  false,
)}</p:notesStyle></p:notesMaster>`;

export function pptxFile(slides: AnySlide[]) {
  const files: Record<string, string | Uint8Array> = {};
  const types = [
    ['/ppt/presentation.xml', 'presentationml.presentation.main'],
    ['/ppt/slideMasters/slideMaster1.xml', 'presentationml.slideMaster'],
    ...[1, 2, 3].map(number => [`/ppt/slideLayouts/slideLayout${number}.xml`, 'presentationml.slideLayout']),
    ['/ppt/theme/theme1.xml', 'theme'],
  ];
  let charts = 0;
  let notes = 0;
  slides.forEach((slide, index) => {
    if (slide.kind === 'chart') {
      charts += 1;
      const table = excelTable({ kind: 'chart', content: slide.chart }, slide.category) as Grid;
      files[`ppt/charts/chart${charts}.xml`] = chartXml(slide.chart);
      files[`ppt/charts/_rels/chart${charts}.xml.rels`] = relations([
        { type: 'package', target: `../embeddings/Microsoft_Excel_Sheet${charts}.xlsx` },
      ]);
      files[`ppt/embeddings/Microsoft_Excel_Sheet${charts}.xlsx`] = excelFile('Sheet1', table);
      types.push([`/ppt/charts/chart${charts}.xml`, 'drawingml.chart']);
    }
    if (slide.kind === 'drawn') {
      if (slide.notes) {
        notes += 1;
        types.push([`/ppt/notesSlides/notesSlide${notes}.xml`, 'presentationml.notesSlide']);
      }
      Object.assign(files, drawnFiles(slide, index + 1, slide.notes ? notes : null));
    } else Object.assign(files, slideFiles(slide, index + 1, charts));
    types.push([`/ppt/slides/slide${index + 1}.xml`, 'presentationml.slide']);
  });
  if (notes) {
    // A master of notes needs a theme of its own, also when it is the same one.
    files['ppt/notesMasters/notesMaster1.xml'] = NOTES_MASTER;
    files['ppt/notesMasters/_rels/notesMaster1.xml.rels'] = relations([{ type: 'theme', target: '../theme/theme2.xml' }]);
    files['ppt/theme/theme2.xml'] = THEME;
    types.push(['/ppt/notesMasters/notesMaster1.xml', 'presentationml.notesMaster'], ['/ppt/theme/theme2.xml', 'theme']);
  }
  Object.assign(files, {
    '[Content_Types].xml': `<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xlsx" ContentType="${OFFICE}.spreadsheetml.sheet"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/>${types
      .map(([part, type]) => `<Override PartName="${part}" ContentType="${OFFICE}.${type}+xml"/>`)
      .join('')}</Types>`,
    '_rels/.rels': relations([{ type: 'officeDocument', target: 'ppt/presentation.xml' }]),
    'ppt/presentation.xml': `<p:presentation ${NAMES}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst>${
      notes ? `<p:notesMasterIdLst><p:notesMasterId r:id="rId${slides.length + 3}"/></p:notesMasterIdLst>` : ''
    }<p:sldIdLst>${slides
      .map((_, index) => `<p:sldId id="${256 + index}" r:id="rId${index + 3}"/>`)
      .join('')}</p:sldIdLst><p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': relations([
      { type: 'slideMaster', target: 'slideMasters/slideMaster1.xml' },
      { type: 'theme', target: 'theme/theme1.xml' },
      ...slides.map((_, index) => ({ type: 'slide', target: `slides/slide${index + 1}.xml` })),
      ...(notes ? [{ type: 'notesMaster', target: 'notesMasters/notesMaster1.xml' }] : []),
    ]),
    'ppt/theme/theme1.xml': THEME,
    'ppt/slideMasters/slideMaster1.xml': MASTER,
    'ppt/slideMasters/_rels/slideMaster1.xml.rels': relations([
      ...[1, 2, 3].map(number => ({ type: 'slideLayout', target: `../slideLayouts/slideLayout${number}.xml` })),
      { type: 'theme', target: '../theme/theme1.xml' },
    ]),
    'ppt/slideLayouts/slideLayout1.xml': layout('title', 'Cover', coverPlace),
    'ppt/slideLayouts/slideLayout2.xml': layout('tx', 'Title and text', titlePlace + bodyPlace),
    'ppt/slideLayouts/slideLayout3.xml': layout('titleOnly', 'Title only', titlePlace),
    ...Object.fromEntries(
      [1, 2, 3].map(number => [
        `ppt/slideLayouts/_rels/slideLayout${number}.xml.rels`,
        relations([{ type: 'slideMaster', target: '../slideMasters/slideMaster1.xml' }]),
      ]),
    ),
  });
  return zipSync(
    Object.fromEntries(
      Object.entries(files).map(([name, file]) => [name, typeof file === 'string' ? strToU8(XML_HEAD + file) : file]),
    ),
  );
}

/** What an artifact becomes in PowerPoint. `tree` is a document's parsed text; a chart has none. */
export function artifactSlides(
  { title, content }: Pick<AiArtifactDetail, 'title' | 'content'>,
  { tree, category }: { tree?: MarkdownTree; category: string },
): AnySlide[] {
  return tree ? documentSlides(title, tree) : [{ kind: 'chart', title, chart: chartSchema.parse(content), category }];
}
