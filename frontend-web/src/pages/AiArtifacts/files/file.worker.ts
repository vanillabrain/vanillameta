import { FileQuestion, fileWords } from './fileWords';

self.onmessage = ({ data }: MessageEvent<FileQuestion>) => self.postMessage(fileWords(data));
self.postMessage('ready');
