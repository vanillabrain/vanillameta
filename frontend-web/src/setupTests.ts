import '@testing-library/jest-dom/vitest';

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
