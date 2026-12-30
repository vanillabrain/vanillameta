import load from '@ironcalc/wasm';
import { calculate } from './calculate';
import type { SheetContent } from './sheetCells';

const loaded = load().then(() => self.postMessage('ready'));

self.onmessage = async ({ data }: MessageEvent<{ content: SheetContent; timezone: string }>) => {
  // A refused promise would not reach the page as an error.
  try {
    await loaded;
    self.postMessage({ values: calculate(data.content, data.timezone) });
  } catch {
    self.postMessage({ values: null });
  }
};
