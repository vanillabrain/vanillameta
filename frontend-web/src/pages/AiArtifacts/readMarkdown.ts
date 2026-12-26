import MarkdownWorker from './markdown.worker?worker';
import type { MarkdownTree } from './parseMarkdown';

const LIMIT_MS = 20_000;

/**
 * Parses in a worker. Some texts keep the parser busy for minutes, and on the page's own thread that freezes the tab for
 * everyone who opens the document. Past the limit it answers with an error. Gives back a way to stop without an answer.
 */
export function readMarkdown(markdown: string, onAnswer: (answer: { tree: MarkdownTree } | { error: Error }) => void) {
  const worker = new MarkdownWorker();
  let limit: ReturnType<typeof setTimeout>;
  const stop = () => {
    clearTimeout(limit);
    worker.terminate();
    // An answer can already be on its way.
    worker.onmessage = null;
    worker.onerror = null;
  };
  const finish: typeof onAnswer = answer => {
    stop();
    onAnswer(answer);
  };
  worker.onmessage = ({ data }: MessageEvent<'ready' | MarkdownTree>) => {
    // The limit is for parsing, not for a slow network that is still loading the worker.
    if (data === 'ready') limit = setTimeout(() => finish({ error: new Error('It takes too long to parse') }), LIMIT_MS);
    else finish({ tree: data });
  };
  worker.onerror = () => finish({ error: new Error('It cannot be parsed') });
  worker.postMessage(markdown);
  return stop;
}
