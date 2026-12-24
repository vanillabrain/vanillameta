import { parseMarkdown } from './parseMarkdown';

self.onmessage = ({ data }: MessageEvent<string>) => self.postMessage(parseMarkdown(data));
self.postMessage('ready');
