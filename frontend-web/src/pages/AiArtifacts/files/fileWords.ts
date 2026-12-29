import type { OfficeOrTextType } from './attachedFile';
import { excelText, slidesText, wordText } from './officeText';
import { csvRows, plainText, ReadText, tableText, TOO_MUCH_TEXT } from './tableText';

/** What the page asks a worker, and what it answers. An error does not keep its identity on the way. */
export type FileQuestion = { type: OfficeOrTextType; bytes: Uint8Array; limit: number };
export type FileAnswer = ReadText | 'tooMuch' | 'unreadable';

type Reader = (bytes: Uint8Array, limit: number) => ReadText;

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

const plain: Reader = (bytes, limit) => plainText(decode(bytes), limit);

const READERS: Record<OfficeOrTextType, Reader> = {
  xlsx: excelText,
  xlsm: excelText,
  csv: (bytes, limit) => tableText(csvRows(decode(bytes)), limit),
  tsv: (bytes, limit) => tableText(csvRows(decode(bytes), '\t'), limit),
  docx: wordText,
  pptx: slidesText,
  txt: plain,
  md: plain,
  json: plain,
  html: plain,
  htm: plain,
};

export function fileWords({ type, bytes, limit }: FileQuestion): FileAnswer {
  try {
    return READERS[type](bytes, limit);
  } catch (cause) {
    return cause === TOO_MUCH_TEXT ? 'tooMuch' : 'unreadable';
  }
}
