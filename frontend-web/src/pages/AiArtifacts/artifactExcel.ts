import { strToU8, zipSync } from 'fflate';
import { AiArtifactDetail } from '@/api/aiArtifactService';
import { chartSchema } from './chartOption';
import { Cell, Grid } from './artifactDraft';
import { sheetSchema } from './sheetSchema';

export const EXCEL_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** The table behind an artifact, or null when it has none. A chart gives its values, under `category` for the labels. */
export function excelTable({ kind, content }: Pick<AiArtifactDetail, 'kind' | 'content'>, category: string): Grid | null {
  if (kind === 'sheet') return sheetSchema.parse(content) as Grid;
  if (kind !== 'chart') return null;
  const { labels, series } = chartSchema.parse(content);
  return {
    columns: [category, ...series.map(item => item.name)],
    rows: labels.map((label, row) => [label, ...series.map(item => item.data[row])]),
  };
}

const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const LINKS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
const PART = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
/** Positions in cellXfs below. */
const STYLE = { plain: 0, heading: 1, wrapped: 2, longNumber: 3 };
/** From 12 digits on Excel shows 1.23E+11 unless told otherwise. Past 15 digits it keeps no more of them anyway. */
const isLong = (value: number) => Number.isInteger(value) && Math.abs(value) >= 1e11 && Math.abs(value) < 1e15;

const escape = (text: string) =>
  text
    // Characters XML cannot hold at all: one of them makes Excel call the whole file damaged.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '')
    // Excel reads _x0041_ as "A", so text that looks like that has its first underscore written as a code.
    .replace(/_(?=x[0-9a-f]{4}_)/gi, '_x005F_')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const letters = (column: number): string =>
  (column >= 26 ? letters(Math.floor(column / 26) - 1) : '') + String.fromCharCode(65 + (column % 26));

/** Text is always written as text, so a cell that starts with "=" shows its characters and never runs. */
const cellXml = (value: Cell, at: string, heading: boolean) => {
  if (value === null || value === '') return '';
  if (typeof value === 'number')
    return `<c r="${at}" s="${isLong(value) ? STYLE.longNumber : STYLE.plain}"><v>${value}</v></c>`;
  if (typeof value === 'boolean') return `<c r="${at}" t="b"><v>${value ? 1 : 0}</v></c>`;
  const style = heading ? STYLE.heading : value.includes('\n') ? STYLE.wrapped : STYLE.plain;
  return `<c r="${at}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${escape(value)}</t></is></c>`;
};

/** Korean, Chinese and Japanese characters take two columns' worth of width. */
const width = (value: Cell) =>
  Math.max(
    ...String(value ?? '')
      .split('\n')
      .map(line => line.length + (line.match(/[\u1100-\uffff]/g)?.length ?? 0)),
  );

/** Excel refuses a file whose sheet name is long, empty, reserved, or has one of these characters. */
const sheetName = (title: string) => {
  const name = title
    .replace(/[[\]:*?/\\\u0000-\u001f]/g, ' ')
    .slice(0, 31)
    .replace(/^['\s]+|['\s]+$/g, '');
  return !name || /^history$/i.test(name) ? 'Sheet1' : name;
};

/** A workbook with one sheet: a bold heading row that stays in sight, then the rows. */
export function excelFile(title: string, { columns, rows }: Grid) {
  const lines = [columns, ...rows].map(
    (cells: Cell[], row) =>
      `<row r="${row + 1}">${cells
        .map((value, column) => cellXml(value, letters(column) + (row + 1), row === 0))
        .join('')}</row>`,
  );
  const widths = columns.map((name, column) => {
    const widest = rows.reduce((most, cells) => Math.max(most, width(cells[column])), width(name));
    return `<col min="${column + 1}" max="${column + 1}" width="${Math.min(60, Math.max(8, widest + 2))}" customWidth="1"/>`;
  });
  const files = {
    '[Content_Types].xml': `<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="${PART}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${PART}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${PART}.styles+xml"/></Types>`,
    '_rels/.rels': `<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${LINKS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<workbook xmlns="${MAIN}" xmlns:r="${LINKS}"><sheets><sheet name="${escape(
      sheetName(title),
    )}" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${LINKS}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${LINKS}/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': `<styleSheet xmlns="${MAIN}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="4"><xf xfId="0"/><xf xfId="0" fontId="1" applyFont="1"/><xf xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf xfId="0" numFmtId="1" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="${MAIN}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths.join(
      '',
    )}</cols><sheetData>${lines.join('')}</sheetData></worksheet>`,
  };
  return zipSync(Object.fromEntries(Object.entries(files).map(([name, xml]) => [name, strToU8(HEAD + xml)])));
}

/** The title as a file name Windows and macOS both accept. */
export const excelFileName = (title: string) =>
  `${
    title
      .replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ')
      .slice(0, 100)
      .trim() || 'artifact'
  }.xlsx`;
