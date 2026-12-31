import '@testing-library/jest-dom/vitest';
import type { SheetContent } from './pages/AiArtifacts/sheet/sheetCells';

// jsdom has no Worker. The same parser runs in the test's own thread.
vi.mock('./pages/AiArtifacts/markdown.worker?worker', async () => {
  const { parseMarkdown } = await import('./pages/AiArtifacts/parseMarkdown');
  return {
    default: class {
      onmessage?: (event: { data: unknown }) => void;
      onerror?: () => void;
      constructor() {
        queueMicrotask(() => this.onmessage?.({ data: 'ready' }));
      }
      postMessage(markdown: string) {
        queueMicrotask(() => {
          let data: unknown;
          try {
            data = structuredClone(parseMarkdown(markdown));
          } catch {
            return this.onerror?.();
          }
          this.onmessage?.({ data });
        });
      }
      terminate() {
        // An answer already on its way still arrives, as in a browser.
      }
    },
  };
});

vi.mock('./pages/AiArtifacts/files/file.worker?worker', async () => {
  const { fileWords } = await import('./pages/AiArtifacts/files/fileWords');
  return {
    default: class {
      onmessage?: (event: { data: unknown }) => void;
      constructor() {
        queueMicrotask(() => this.onmessage?.({ data: 'ready' }));
      }
      postMessage(question: Parameters<typeof fileWords>[0]) {
        queueMicrotask(() => this.onmessage?.({ data: structuredClone(fileWords(question)) }));
      }
      terminate() {
        // Nothing runs apart from the test.
      }
    },
  };
});

vi.mock('./pages/AiArtifacts/sheet/sheet.worker?worker', () => ({
  default: class {
    onmessage?: (event: { data: unknown }) => void;
    async postMessage({ content, timezone }: { content: SheetContent; timezone: string }) {
      const { readFileSync } = await import('node:fs');
      const { initSync } = await import('@ironcalc/wasm');
      initSync({ module: readFileSync('node_modules/@ironcalc/wasm/wasm_bg.wasm') });
      const { calculate } = await import('./pages/AiArtifacts/sheet/calculate');
      this.onmessage?.({ data: { values: calculate(content, timezone) } });
    }
    terminate() {
      // Nothing runs apart from the test.
    }
  },
}));
