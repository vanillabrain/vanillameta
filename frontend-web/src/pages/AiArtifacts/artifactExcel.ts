import { strToU8, zipSync } from 'fflate';
import { AiArtifactDetail } from '@/api/aiArtifactService';
import { chartSchema } from './chartOption';
import { Cell, Grid } from './artifactDraft';
import { XML_HEAD, xmlEscape, xmlText } from './exportFile';
import { amountIn, dayIn, hasFormula, isFormula, Value, withDays } from './sheet/sheetCells';
import { isError } from './sheet/shownSheet';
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

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const LINKS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
const PART = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
/** Positions in cellXfs below. */
const STYLE = { plain: 0, heading: 1, wrapped: 2, longNumber: 3, date: 4, time: 5, currency: 6 };
/** Each has two styles from STYLE.currency on: for whole amounts, and for others. */
const CURRENCIES = ['₩', '￦', '$', '€', '£', '¥', '원'];
const CURRENCY_FORMATS = CURRENCIES.reduce<string[]>(
  (all, sign) => [
    ...all,
    ...['#,##0', '#,##0.00##'].map(digits => (sign === '원' ? `${digits}"${sign}"` : `"${sign}"${digits}`)),
  ],
  [],
);
/** From 12 digits on Excel shows 1.23E+11 unless told otherwise. Past 15 digits it keeps no more of them anyway. */
const isLong = (value: number) => Number.isInteger(value) && Math.abs(value) >= 1e11 && Math.abs(value) < 1e15;

// Excel reads _x0041_ as "A", so text that looks like that has its first underscore written as a code.
// After the characters that are dropped, or one of them inside the code would hide it.
const escape = (text: string) => xmlEscape(xmlText(text).replace(/_(?=x[0-9a-f]{4}_)/gi, '_x005F_'));

const letters = (column: number): string =>
  (column >= 26 ? letters(Math.floor(column / 26) - 1) : '') + String.fromCharCode(65 + (column % 26));

/** Excel knows these only by a longer name in the file, and shows #NAME? for the short one. */
const NEWER_NAMES = `
  ACOT ACOTH AGGREGATE ANCHORARRAY ARABIC ARRAYTOTEXT BASE BETA.DIST BETA.INV BINOM.DIST BINOM.DIST.RANGE
  BINOM.INV BITAND BITLSHIFT BITOR BITRSHIFT BITXOR BYCOL BYROW CEILING.MATH CEILING.PRECISE CHISQ.DIST
  CHISQ.DIST.RT CHISQ.INV CHISQ.INV.RT CHISQ.TEST CHOOSECOLS CHOOSEROWS COMBINA CONCAT CONFIDENCE.NORM
  CONFIDENCE.T COT COTH COVARIANCE.P COVARIANCE.S CSC CSCH DAYS DECIMAL DETECTLANGUAGE DROP ENCODEURL ERF.PRECISE
  ERFC.PRECISE EXPAND EXPON.DIST F.DIST F.DIST.RT F.INV F.INV.RT F.TEST FILTERXML FLOOR.MATH FLOOR.PRECISE
  FORECAST.ETS FORECAST.ETS.CONFINT FORECAST.ETS.SEASONALITY FORECAST.ETS.STAT FORECAST.LINEAR FORMULATEXT GAMMA
  GAMMA.DIST GAMMA.INV GAMMALN.PRECISE GAUSS GROUPBY HSTACK HYPGEOM.DIST IFNA IFS IMAGE IMCOSH IMCOT IMCSC IMCSCH
  IMPORTCSV IMPORTTEXT IMSEC IMSECH IMSINH IMTAN ISFORMULA ISOMITTED ISOWEEKNUM LAMBDA LET LOGNORM.DIST
  LOGNORM.INV MAKEARRAY MAP MAXIFS MINIFS MODE.MULT MODE.SNGL MUNIT NEGBINOM.DIST NORM.DIST NORM.INV NORM.S.DIST
  NORM.S.INV NUMBERVALUE PDURATION PERCENTILE.EXC PERCENTILE.INC PERCENTOF PERCENTRANK.EXC PERCENTRANK.INC
  PERMUTATIONA PHI PIVOTBY POISSON.DIST QUARTILE.EXC QUARTILE.INC QUERYSTRING RANDARRAY RANK.AVG RANK.EQ REDUCE
  REGEXEXTRACT REGEXREPLACE REGEXTEST RRI SCAN SEC SECH SEQUENCE SHEET SHEETS SINGLE SKEW.P SORTBY STDEV.P STDEV.S
  STOCKHISTORY SWITCH T.DIST T.DIST.2T T.DIST.RT T.INV T.INV.2T T.TEST TAKE TEXTAFTER TEXTBEFORE TEXTJOIN
  TEXTSPLIT TOCOL TOROW TRANSLATE TRIMRANGE UNICHAR UNICODE UNIQUE VALUETOTEXT VAR.P VAR.S VSTACK WEBSERVICE
  WEIBULL.DIST WRAPCOLS WRAPROWS XLOOKUP XMATCH XOR Z.TEST
`;
const NEWER = new RegExp(
  String.raw`"(?:[^"]|"")*"|(?<![\w.])(?:(FILTER|SORT)|${NEWER_NAMES.trim()
    .replace(/\./g, '\\.')
    .split(/\s+/)
    .join('|')})(?=\()`,
  'gi',
);
const excelFormula = (formula: string) =>
  withDays(formula)
    .slice(1)
    .replace(NEWER, (name, sheets) => (name[0] === '"' ? name : `_xlfn.${sheets ? '_xlws.' : ''}${name.toUpperCase()}`));
const EXCEL_ERRORS = ['#DIV/0!', '#N/A', '#NUM!', '#REF!', '#VALUE!'];
const DATE = /^\d{4}-\d\d-\d\d( \d\d:\d\d)?$/;

/**
 * Only a formula that was calculated here goes in as one. What cannot be read would make Excel call the file broken,
 * and a function unknown here may be one that sends the cells of whoever opens the file to a server.
 */
const formulaXml = (formula: string, value: Value, at: string) => {
  const cell = (style: number, type: string, result: string) =>
    `<c r="${at}" s="${style}"${type && ` t="${type}"`}><f>${xmlEscape(
      xmlText(excelFormula(formula)),
    )}</f><v>${result}</v></c>`;
  if (isError(value)) return EXCEL_ERRORS.includes(value.error) ? cell(STYLE.plain, 'e', value.error) : null;
  if (typeof value === 'number') return cell(isLong(value) ? STYLE.longNumber : STYLE.plain, '', String(value));
  if (typeof value === 'boolean') return cell(STYLE.plain, 'b', value ? '1' : '0');
  const [date, time] = DATE.exec(value ?? '') ?? [];
  return cell(date ? (time ? STYLE.time : STYLE.date) : STYLE.plain, 'str', escape(value ?? ''));
};

/** Text is always written as text, so what starts with "=" shows its characters and never runs. */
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

/**
 * A workbook with one sheet: a bold heading row that stays in sight, then the rows. With `values`, what the formulas
 * come to, they are formulas in the file too; without it they are texts.
 */
export function excelFile(title: string, { columns, rows }: Grid, values: Value[][] | null = null) {
  const counted = !!values && hasFormula({ columns, rows });
  const written = (cell: Cell, row: number, column: number, at: string) => {
    if (values && isFormula(cell)) {
      const xml = formulaXml(cell, values[row][column], at);
      if (xml) return xml;
    }
    // A total here counts "1.50". Excel would leave the text out, and come to another total.
    const amount = counted && typeof cell === 'string' ? amountIn(cell) : null;
    const sign = amount === null ? -1 : CURRENCIES.findIndex(mark => String(cell).includes(mark));
    if (amount !== null && sign >= 0)
      return `<c r="${at}" s="${STYLE.currency + 2 * sign + (Number.isInteger(amount) ? 0 : 1)}"><v>${amount}</v></c>`;
    // So is a date, which Excel would otherwise compare as a text.
    const day = counted && typeof cell === 'string' ? dayIn(cell) : null;
    if (day !== null) return `<c r="${at}" s="${Number.isInteger(day) ? STYLE.date : STYLE.time}"><v>${day}</v></c>`;
    return cellXml(amount ?? cell, at, false);
  };
  const lines = [columns, ...rows].map(
    (cells: Cell[], row) =>
      `<row r="${row + 1}">${cells
        .map((value, column) => {
          const at = letters(column) + (row + 1);
          return row === 0 ? cellXml(value, at, true) : written(value, row - 1, column, at);
        })
        .join('')}</row>`,
  );
  const widths = columns.map((name, column) => {
    const widest = (values ?? rows).reduce((most, cells) => {
      const value = cells[column];
      return Math.max(most, width(isError(value) ? value.error : value));
    }, width(name));
    return `<col min="${column + 1}" max="${column + 1}" width="${Math.min(60, Math.max(8, widest + 2))}" customWidth="1"/>`;
  });
  const files = {
    '[Content_Types].xml': `<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/xl/workbook.xml" ContentType="${PART}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${PART}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${PART}.styles+xml"/></Types>`,
    '_rels/.rels': `<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${LINKS}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml': `<workbook xmlns="${MAIN}" xmlns:r="${LINKS}"><sheets><sheet name="${escape(
      sheetName(title),
    )}" sheetId="1" r:id="rId1"/></sheets>${counted ? '<calcPr fullCalcOnLoad="1"/>' : ''}</workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${LINKS}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${LINKS}/styles" Target="styles.xml"/></Relationships>`,
    'xl/styles.xml': `<styleSheet xmlns="${MAIN}"><numFmts count="${
      2 + CURRENCY_FORMATS.length
    }"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/><numFmt numFmtId="165" formatCode="yyyy\\-mm\\-dd\\ hh:mm"/>${CURRENCY_FORMATS.map(
      (format, index) => `<numFmt numFmtId="${166 + index}" formatCode="${xmlEscape(format)}"/>`,
    ).join(
      '',
    )}</numFmts><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="${
      6 + CURRENCY_FORMATS.length
    }"><xf xfId="0"/><xf xfId="0" fontId="1" applyFont="1"/><xf xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf xfId="0" numFmtId="1" applyNumberFormat="1"/><xf xfId="0" numFmtId="164" applyNumberFormat="1"/><xf xfId="0" numFmtId="165" applyNumberFormat="1"/>${CURRENCY_FORMATS.map(
      (_, index) => `<xf xfId="0" numFmtId="${166 + index}" applyNumberFormat="1"/>`,
    ).join('')}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="${MAIN}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths.join(
      '',
    )}</cols><sheetData>${lines.join('')}</sheetData></worksheet>`,
  };
  return zipSync(Object.fromEntries(Object.entries(files).map(([name, xml]) => [name, strToU8(XML_HEAD + xml)])));
}
