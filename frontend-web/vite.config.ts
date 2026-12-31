import { serviceWorkerBuild } from './plugins/service-worker';
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import svgr from 'vite-plugin-svgr';
import path from 'path';
import type { Plugin, ViteDevServer, PreviewServer } from 'vite';
import tailwindcss from '@tailwindcss/vite';

// Protected organization documents are embeddable only by our trusted same-origin portal.
// Public /embed and /share routes keep their existing framing behavior.
const documentHeaders: Plugin = {
  name: 'document-headers',
  configureServer: installDocumentHeaders,
  configurePreviewServer: installDocumentHeaders,
};
function installDocumentHeaders(server: ViteDevServer | PreviewServer) {
  server.middlewares.use((req, res, next) => {
    if (/^\/organizations(?:[/?]|$)/.test(req.url || '')) {
      res.setHeader('Content-Security-Policy', "frame-ancestors 'self'");
      res.setHeader('Cache-Control', 'no-store');
    }
    // Keeps an HTML artifact from connecting anywhere. See public/artifact-frame.html.
    if (/^\/artifact-frame\.html(?:\?|$)/.test(req.url || '')) res.setHeader('Connection-Allowlist', '()');
    next();
  });
}
export default defineConfig({
  plugins: [
    serviceWorkerBuild(),
    documentHeaders,
    tailwindcss(),
    react(),
    // CRA 호환: import { ReactComponent as X } from '*.svg'
    svgr(),
  ],
  resolve: {
    // Managed worktrees share node_modules; keep asset ?url imports inside the worktree.
    preserveSymlinks: true,
    dedupe: ['react', 'react-dom'],
    alias: {
      '@': path.resolve(__dirname, 'src'),
      // Its build for browsers needs a page. The document parser runs in a worker, which has none.
      'decode-named-character-reference': path.resolve(__dirname, 'node_modules/decode-named-character-reference/index.js'),
    },
  },
  // CRA 환경변수(REACT_APP_*)를 그대로 사용
  envPrefix: 'REACT_APP_',
  server: {
    port: 3000,
  },
  build: {
    outDir: 'build',
    // echarts 등 대용량 차트 라이브러리 번들 경고 임계치
    chunkSizeWarningLimit: 2000,
  },
  css: {
    lightningcss: {
      // react-grid-layout 등 구형 CSS의 IE star hack(*margin 등)을 strip하고 빌드 계속 진행
      errorRecovery: true,
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./src/setupTests.ts'],
    exclude: ['**/node_modules/**', 'e2e/**', 'qa/**'],
    // The rules of the design fonts are read as text. Without this a test gets them empty.
    css: { include: [/@fontsource\/.*\?raw/] },
  },
});
