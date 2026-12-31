import load from '@ironcalc/wasm';
import type { FilledSheet } from './metricCells';
import { calculateFilled } from './metricLookups';

const loaded = load().then(() => self.postMessage('ready'));

self.onmessage = async ({ data }: MessageEvent<{ content: FilledSheet; timezone: string }>) => {
  // A refused promise would not reach the page as an error.
  try {
    await loaded;
    self.postMessage(calculateFilled(data.content, data.timezone));
  } catch {
    self.postMessage(null);
  }
};
