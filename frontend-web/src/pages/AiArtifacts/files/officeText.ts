import { strFromU8, unzipSync } from 'fflate';
import { Cell } from '../artifactDraft';
import { ReadText, TOO_MUCH_TEXT, numberIn, plainText, tableText, tidy } from './tableText';

/** A small file can unpack to gigabytes; past this the browser would freeze. */
const MOST_UNPACKED = 80 * 1024 * 1024;
const MOST_SHEETS = 10;
const MOST_COLUMNS = 100;

type Parts = Map<string, Document>;

function unpack(file: Uint8Array, wanted: RegExp): Parts {
  let size = 0;
  const files = unzipSync(file, {
    filter: ({ name, originalSize }) => {
      if (!wanted.test(name)) return false;
      size += originalSize;
      if (size > MOST_UNPACKED) throw TOO_MUCH_TEXT;
      return true;
    },
  });
  return new Map(
    Object.entries(files).map(([name, bytes]) => {
      const xml = new DOMParser().parseFromString(strFromU8(bytes), 'application/xml');
      if (xml.getElementsByTagName('parsererror').length) throw new Error(`Unreadable part: ${name}`);
      return [name, xml];
    }),
  );
}

const all = (from: Document | Element, name: string) => Array.from(from.getElementsByTagNameNS('*', name));
const children = (from: Element, name: string) => Array.from(from.children).filter(item => item.localName === name);

/** The parts a list names by relationship id, such as the sheets of a workbook, in the order of the list. */
function related(parts: Parts, list: string, items: Element[]): { item: Element; part: Document }[] {
  const folder = list.slice(0, list.lastIndexOf('/'));
  const links = parts.get(`${folder}/_rels/${list.slice(folder.length + 1)}.rels`);
  const targets = new Map(
    (links ? all(links, 'Relationship') : []).map(link => {
      const target = link.getAttribute('Target') ?? '';
      return [link.getAttribute('Id'), target.startsWith('/') ? target.slice(1) : `${folder}/${target}`];
    }),
  );
  return items.flatMap(item => {
    const id = Array.from(item.attributes).find(({ name }) => /:id$/.test(name))?.value ?? null;
    const part = parts.get(targets.get(id) ?? '');
    return part ? [{ item, part }] : [];
  });
}

type Shown = 'date' | 'elapsed' | 'percent' | null;

/** How a number format shows its number: Excel keeps a date and a percentage as a plain number. */
function shownBy(id: number, code: string | undefined): Shown {
  if (id === 9 || id === 10) return 'percent';
  if (id === 46) return 'elapsed';
  if ((id >= 14 && id <= 22) || (id >= 27 && id <= 36) || (id >= 45 && id <= 47) || (id >= 50 && id <= 58)) return 'date';
  if (!code) return null;
  if (/\[(h+|m+|s+)\]/i.test(code)) return 'elapsed';
  const bare = code.replace(/"[^"]*"|\\.|_.|\*.|\[[^\]]*\]/g, '');
  if (/%/.test(bare)) return 'percent';
  return /[ymdhs]/i.test(bare.replace(/general/gi, '')) ? 'date' : null;
}

function shownNumber(value: number, shown: Shown, since1904: boolean): Cell {
  if (shown === 'percent') return `${Number((value * 100).toPrecision(6))}%`;
  if (shown === 'elapsed') {
    const minutes = Math.round(value * 24 * 60);
    return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
  }
  if (shown === 'date' && value >= 0 && value < 2958466) {
    const days = value + (since1904 ? 1462 : 0);
    const text = new Date(Date.UTC(1899, 11, 30) + Math.round(days * 86400) * 1000).toISOString();
    const time = text.slice(11, 16);
    if (value < 1) return time;
    return time === '00:00' ? text.slice(0, 10) : `${text.slice(0, 10)} ${time}`;
  }
  return tidy(value);
}

/** Without the reading aid (rPh) that Japanese text carries beside its words. */
const richText = (from: Element) =>
  all(from, 't')
    .filter(item => item.parentElement?.localName !== 'rPh')
    .map(item => item.textContent ?? '')
    .join('')
    .replace(/_x([0-9a-f]{4})_/gi, (_, code) => String.fromCharCode(parseInt(code, 16)));

const columnOf = (at: string) =>
  (/^[A-Z]+/.exec(at)?.[0] ?? '').split('').reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1;

const rowOf = (at: string) => Number(/\d+$/.exec(at)?.[0] ?? 0) - 1;

export function excelText(file: Uint8Array, limit: number): ReadText {
  const parts = unpack(
    file,
    /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|styles\.xml|worksheets\/[^/]+\.xml)$/,
  );
  const book = parts.get('xl/workbook.xml');
  if (!book) throw new Error('Not a workbook');
  const strings = parts.get('xl/sharedStrings.xml');
  const words = strings ? all(strings, 'si').map(richText) : [];
  const styles = parts.get('xl/styles.xml');
  const codes = new Map(
    (styles ? all(styles, 'numFmt') : []).map(item => [
      Number(item.getAttribute('numFmtId')),
      item.getAttribute('formatCode') ?? undefined,
    ]),
  );
  const formats = styles ? all(styles, 'cellXfs').flatMap(item => children(item, 'xf')) : [];
  const shown = formats.map(item => {
    const id = Number(item.getAttribute('numFmtId'));
    return shownBy(id, codes.get(id));
  });
  const since1904 = /^(1|true)$/.test(all(book, 'workbookPr')[0]?.getAttribute('date1904') ?? '');

  const cellIn = (cell: Element): Cell => {
    const type = cell.getAttribute('t');
    if (type === 'inlineStr') return richText(cell);
    const value = children(cell, 'v')[0]?.textContent ?? '';
    // Excel keeps the result of a formula; other programs may leave it out. An empty text (str) is a result.
    if (value === '') return children(cell, 'f').length && type !== 'str' ? '(not calculated)' : null;
    if (type === 's') return words[Number(value)] ?? null;
    if (type === 'b') return value === '1';
    if (type === 'str' || type === 'e' || type === 'd') return value;
    const number = Number(value);
    return Number.isFinite(number) ? shownNumber(number, shown[Number(cell.getAttribute('s') ?? 0)], since1904) : value;
  };

  // What the workbook hides from its reader is not sent either.
  const isOn = (item: Element, name: string) => /^(1|true)$/.test(item.getAttribute(name) ?? '');
  const listed = all(book, 'sheet');
  const visible = listed.filter(item => !/hidden/i.test(item.getAttribute('state') ?? ''));
  const sheets = related(parts, 'xl/workbook.xml', visible);
  let hidden = visible.length < listed.length;
  let partial = sheets.length > MOST_SHEETS;

  const tableIn = (sheet: Document) => {
    const hiddenColumns = all(sheet, 'col')
      .filter(item => isOn(item, 'hidden'))
      .map(item => [Number(item.getAttribute('min')) - 1, Number(item.getAttribute('max')) - 1]);
    const isHidden = (column: number) => hiddenColumns.some(([from, to]) => column >= from && column <= to);
    const grid = new Map<number, Cell[]>();
    let hiddenRows = 0;
    let next = 0;
    all(sheet, 'row').forEach(row => {
      const at = Number(row.getAttribute('r') ?? next + 1) - 1;
      next = at + 1;
      const cells: Cell[] = [];
      let column = -1;
      children(row, 'c').forEach(cell => {
        const place = cell.getAttribute('r');
        column = place ? columnOf(place) : column + 1;
        const value = cellIn(cell);
        if (value === null) return;
        if (isHidden(column)) hidden = true;
        else if (column >= MOST_COLUMNS) partial = true;
        else cells[column] = value;
      });
      if (isOn(row, 'hidden')) hiddenRows += cells.length ? 1 : 0;
      else grid.set(at, cells);
    });
    // A label merged over several rows belongs to each of them. An amount does not: it would count twice.
    all(sheet, 'mergeCell').forEach(item => {
      const [from, to] = (item.getAttribute('ref') ?? '').split(':');
      if (!to) return;
      const [column, first, last] = [columnOf(from), rowOf(from), rowOf(to)];
      const label = grid.get(first)?.[column];
      if (typeof label !== 'string' || numberIn(label) !== null) return;
      grid.forEach((cells, at) => {
        if (at > first && at <= last) cells[column] = label;
      });
    });
    if (hiddenRows) hidden = true;
    const rows = Array.from(grid.values(), cells => Array.from(cells, cell => cell ?? null)).filter(row => row.length);
    return { rows, hiddenRows };
  };
  const tables = sheets.slice(0, MOST_SHEETS).flatMap(({ item, part }) => {
    const table = tableIn(part);
    return table.rows.length ? [{ name: item.getAttribute('name') ?? '', ...table }] : [];
  });

  let left = limit;
  const texts = [
    ...(sheets.length > MOST_SHEETS ? [`[${sheets.length - MOST_SHEETS} more sheets are left out]`] : []),
    ...(partial && sheets.length <= MOST_SHEETS ? [`[only the first ${MOST_COLUMNS} columns of a sheet are given]`] : []),
    ...(hidden ? ['[the workbook has hidden rows, columns or sheets; they are not included]'] : []),
  ];
  left -= texts.join('\n\n').length + 2;
  tables.forEach(({ name, rows, hiddenRows }, index) => {
    const title = `## ${name}\n`;
    const read = tableText(rows, Math.floor(left / (tables.length - index)) - title.length - 2, hiddenRows);
    partial = partial || read.partial;
    texts.push(title + read.text);
    left -= title.length + read.text.length + 2;
  });
  return { text: tables.length ? texts.join('\n\n') : '', partial, hidden };
}

function paragraphText(paragraph: Element): string {
  return Array.from(paragraph.getElementsByTagNameNS('*', '*'))
    .filter(item => ['t', 'tab', 'br', 'cr'].includes(item.localName) && item.parentElement?.localName !== 'tabs')
    .map(item => (item.localName === 't' ? item.textContent : item.localName === 'tab' ? '\t' : '\n'))
    .join('');
}

function blockText(block: Element): string {
  if (block.localName === 'tbl')
    return children(block, 'tr')
      .map(row =>
        children(row, 'tc')
          .map(cell => all(cell, 'p').map(paragraphText).join(' ').replace(/\s+/g, ' ').trim())
          .join('\t'),
      )
      .join('\n');
  if (block.localName === 'p') {
    const level = /^(?:heading|제목)\s*([1-6])$/i.exec(
      all(block, 'pStyle')[0]?.getAttributeNS(block.namespaceURI, 'val') ?? '',
    );
    const text = paragraphText(block).trim();
    return text && level ? `${'#'.repeat(Number(level[1]))} ${text}` : text;
  }
  // A cover page or a table of contents wraps its paragraphs.
  return block.localName === 'sdt' || block.localName === 'sdtContent'
    ? Array.from(block.children).map(blockText).filter(Boolean).join('\n')
    : '';
}

export function wordText(file: Uint8Array, limit: number): ReadText {
  const document = unpack(file, /^word\/document\.xml$/).get('word/document.xml');
  const body = document && all(document, 'body')[0];
  if (!body) throw new Error('Not a document');
  // Old programs get a second copy of a drawing's text in a Fallback.
  all(body, 'Fallback').forEach(item => item.remove());
  return plainText(Array.from(body.children).map(blockText).filter(Boolean).join('\n\n'), limit);
}

export function slidesText(file: Uint8Array, limit: number): ReadText {
  const parts = unpack(file, /^ppt\/(presentation\.xml|_rels\/presentation\.xml\.rels|slides\/[^/]+\.xml)$/);
  const deck = parts.get('ppt/presentation.xml');
  if (!deck) throw new Error('Not a presentation');
  const slides = related(parts, 'ppt/presentation.xml', all(deck, 'sldId'))
    .filter(({ part }) => !/^(0|false)$/.test(part.documentElement.getAttribute('show') ?? ''))
    .map(({ part }, index) => {
      all(part, 'Fallback').forEach(item => item.remove());
      const lines = all(part, 'p')
        .filter(item => item.namespaceURI?.includes('drawingml'))
        .map(paragraphText);
      const text = lines
        .map(line => line.trim())
        .filter(Boolean)
        .join('\n');
      return text && `## Slide ${index + 1}\n${text}`;
    });
  return plainText(slides.filter(Boolean).join('\n\n'), limit);
}
