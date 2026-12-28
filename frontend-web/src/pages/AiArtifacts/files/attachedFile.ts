import { csvRows, plainText, READER_NOT_LOADED, ReadText, tableText, TOO_MUCH_TEXT } from './tableText';

/** In step with ai-artifact-files.ts on the server, which refuses more. */
export const MAX_FILES = 3;
export const MAX_FILE_TEXT = 20_000;
export const MAX_FILE_MB = 10;

export type AttachedFile = { name: string } & ReadText;
export type FileProblem = 'type' | 'size' | 'tooMuch' | 'empty' | 'unreadable' | 'reader';

type Reader = (bytes: Uint8Array) => ReadText | Promise<ReadText>;

/** Text as Korean Windows and Excel save it: UTF-8, UTF-16 with a mark, or EUC-KR. */
function decode(bytes: Uint8Array): string {
  const wide = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff && 'utf-16be';
  if (wide) return new TextDecoder(wide).decode(bytes);
  if (bytes.includes(0)) throw new Error('Not text');
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('euc-kr', { fatal: true }).decode(bytes);
  }
}

const orNotLoaded = (): never => {
  throw READER_NOT_LOADED;
};
const office = () => import('./officeText').catch(orNotLoaded);
const pdf = () => import('./pdfText').catch(orNotLoaded);

const plain: Reader = bytes => plainText(decode(bytes), MAX_FILE_TEXT);
const table: Reader = bytes => tableText(csvRows(decode(bytes)), MAX_FILE_TEXT);
const excel: Reader = async bytes => (await office()).excelText(bytes, MAX_FILE_TEXT);

const READERS: Record<string, Reader> = {
  xlsx: excel,
  xlsm: excel,
  csv: table,
  tsv: bytes => tableText(csvRows(decode(bytes), '\t'), MAX_FILE_TEXT),
  docx: async bytes => (await office()).wordText(bytes, MAX_FILE_TEXT),
  pptx: async bytes => (await office()).slidesText(bytes, MAX_FILE_TEXT),
  pdf: async bytes => (await pdf()).pdfText(bytes, MAX_FILE_TEXT),
  txt: plain,
  md: plain,
  json: plain,
  html: plain,
  htm: plain,
};

export const FILE_TYPES = Object.keys(READERS)
  .map(type => `.${type}`)
  .join(',');

/** Reads the words and tables of a file here in the browser, or says why it cannot. */
export async function readAttachedFile(file: File): Promise<AttachedFile | FileProblem> {
  const reader = READERS[/\.([^.]+)$/.exec(file.name)?.[1].toLowerCase() ?? ''];
  if (!reader) return 'type';
  if (file.size > MAX_FILE_MB * 1024 * 1024) return 'size';
  try {
    const { text, partial, hidden } = await reader(new Uint8Array(await file.arrayBuffer()));
    return text.trim() ? { name: file.name.normalize('NFC').slice(-200), text, partial, hidden } : 'empty';
  } catch (cause) {
    if (cause === READER_NOT_LOADED) return 'reader';
    return cause === TOO_MUCH_TEXT ? 'tooMuch' : 'unreadable';
  }
}
