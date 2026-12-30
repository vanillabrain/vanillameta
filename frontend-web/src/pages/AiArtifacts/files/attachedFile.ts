import FileWorker from './file.worker?worker';
import { AttachedImage, IMAGE_TYPES, isImage, readAttachedImage } from './attachedImage';
import type { FileAnswer, FileQuestion } from './fileWords';
import { READER_NOT_LOADED, ReadText, TOO_MUCH_TEXT } from './tableText';

/** In step with ai-artifact-files.ts on the server, which refuses more. */
export const MAX_FILES = 3;
export const MAX_FILE_TEXT = 20_000;
export const MAX_FILE_MB = 10;
const LONGEST_READ_MS = 30_000;
/** For a slow network that is still loading the worker. */
const LONGEST_START_MS = 60_000;

/** The words of a file, or a picture to look at. */
export type AttachedFile = { name: string } & ReadText & { image?: AttachedImage };
export type FileProblem = 'type' | 'size' | 'tooMuch' | 'empty' | 'unreadable' | 'reader' | 'image';

const OFFICE_AND_TEXT = ['xlsx', 'xlsm', 'csv', 'tsv', 'docx', 'pptx', 'txt', 'md', 'json', 'html', 'htm'] as const;
export type OfficeOrTextType = (typeof OFFICE_AND_TEXT)[number];

export const FILE_TYPES = [...[...OFFICE_AND_TEXT, 'pdf'].map(type => `.${type}`), IMAGE_TYPES].join(',');

/** Reads in a worker: a large workbook takes seconds, and on the page's own thread that freezes the tab. */
function wordsIn(question: FileQuestion): Promise<FileAnswer | 'reader'> {
  return new Promise(resolve => {
    let worker: Worker;
    try {
      worker = new FileWorker();
    } catch {
      // A browser can refuse to start a worker at all.
      resolve('reader');
      return;
    }
    let started = false;
    let limit: ReturnType<typeof setTimeout>;
    const finish = (answer: FileAnswer | 'reader') => {
      clearTimeout(limit);
      worker.terminate();
      resolve(answer);
    };
    worker.onmessage = ({ data }: MessageEvent<'ready' | FileAnswer>) => {
      if (data !== 'ready') {
        finish(data);
        return;
      }
      started = true;
      clearTimeout(limit);
      limit = setTimeout(() => finish('tooMuch'), LONGEST_READ_MS);
      worker.postMessage(question, [question.bytes.buffer]);
    };
    // Once it runs it answers every error itself, so what breaks it then is the size of the file.
    worker.onerror = () => finish(started ? 'tooMuch' : 'reader');
    limit = setTimeout(() => finish('reader'), LONGEST_START_MS);
  });
}

async function pdfWords(bytes: Uint8Array): Promise<ReadText | FileProblem> {
  try {
    const { pdfText } = await import('./pdfText').catch(() => {
      throw READER_NOT_LOADED;
    });
    return await pdfText(bytes, MAX_FILE_TEXT);
  } catch (cause) {
    if (cause === READER_NOT_LOADED) return 'reader';
    return cause === TOO_MUCH_TEXT ? 'tooMuch' : 'unreadable';
  }
}

/** Reads the words and tables of a file here in the browser, or says why it cannot. */
export async function readAttachedFile(file: File): Promise<AttachedFile | FileProblem> {
  const ending = /\.([^.]+)$/.exec(file.name)?.[1].toLowerCase() ?? '';
  const type = OFFICE_AND_TEXT.find(known => known === ending);
  const picture = !type && isImage(file);
  if (!type && !picture && ending !== 'pdf') return 'type';
  if (file.size > MAX_FILE_MB * 1024 * 1024) return 'size';
  if (picture) {
    const image = await readAttachedImage(file);
    return typeof image === 'string' ? image : { name: image.name, text: '', partial: false, image };
  }
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    return 'unreadable';
  }
  const words = type ? await wordsIn({ type, bytes, limit: MAX_FILE_TEXT }) : await pdfWords(bytes);
  if (typeof words === 'string') return words;
  return words.text.trim() ? { ...words, name: file.name.normalize('NFC').slice(-200) } : 'empty';
}
