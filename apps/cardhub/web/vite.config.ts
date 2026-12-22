/// <reference types="vitest" />
import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { visualizer } from 'rollup-plugin-visualizer';
import { earlyStartPlugin } from './vite-plugins/early-start.js';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// Force the ESM entry. @repo/shared is published as CJS, and a default
// `require('zod')` otherwise pulls zod's CJS build, which eagerly loads every
// locale and also duplicates the ESM copy already used by other packages.
const zodEsmEntry = path.join(path.dirname(require.resolve('zod/package.json')), 'index.js');
// Point the web bundler at the TypeScript sources so unused CJS barrel
// re-exports (admin schemas, catalog-import, …) can be tree-shaken. The API
// still consumes the CJS `dist` build.
const sharedNewsAdminCopy = path.resolve(
  __dirname,
  '../../../packages/shared/src/i18n/news-admin.ts',
);
const sharedSrcEntry = path.resolve(__dirname, '../../../packages/shared/src/index.ts');
// The app (dev and build) gets the web barrel: zh-CN copy bundled, en-US loaded
// on demand, admin copy registered by the admin route chunks. Unit tests keep
// the full barrel so every locale is there synchronously.
const sharedWebEntry = path.resolve(__dirname, '../../../packages/shared/src/web.ts');
const sharedAdminCopy = path.resolve(__dirname, '../../../packages/shared/src/i18n/admin.ts');

const enableVisualizer = process.env.BUNDLE_VISUALIZE === '1';

// The Playwright smoke job points this at an API that is not on :4000.
// Unset keeps the local `pnpm dev` proxy.
const apiOrigin = process.env.CARDHUB_API_ORIGIN ?? 'http://localhost:4000';
const apiProxy = {
  '/trpc': {
    target: apiOrigin,
    changeOrigin: true,
  },
  '/health': {
    target: apiOrigin,
    changeOrigin: true,
  },
};

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    // CH-255 A: start route chunks and the series batch before the entry runs.
    earlyStartPlugin(),
    enableVisualizer
      ? visualizer({
          filename: 'dist/stats.html',
          template: 'treemap',
          gzipSize: true,
          brotliSize: true,
        })
      : null,
  ].filter(Boolean),
  resolve: {
    alias: [
      { find: '@', replacement: path.resolve(__dirname, 'src') },
      { find: /^zod$/, replacement: zodEsmEntry },
      {
        find: /^@repo\/shared$/,
        replacement: process.env.VITEST ? sharedSrcEntry : sharedWebEntry,
      },
      { find: /^@repo\/shared\/i18n-admin$/, replacement: sharedAdminCopy },
      { find: /^@repo\/shared\/i18n-news-admin$/, replacement: sharedNewsAdminCopy },
    ],
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: apiProxy,
  },
  preview: {
    proxy: apiProxy,
  },
  build: {
    outDir: 'dist',
    // Hidden maps for Sentry upload (CH-247). JS has no sourceMappingURL.
    // Dockerfile.web sets CARDHUB_WEB_SOURCEMAP=hidden in the builder and
    // strips *.map before the runner image.
    sourcemap: process.env.CARDHUB_WEB_SOURCEMAP === 'hidden' ? 'hidden' : false,
  },
  // Most shared packages (@repo/*) ship as CommonJS so the NestJS API can
  // require() them directly. @repo/shared is aliased to its TypeScript
  // sources above so the web build can tree-shake the barrel. Other
  // packages are still pre-bundled from CJS to expose named ES exports.
  optimizeDeps: {
    include: ['@repo/stores', '@repo/trpc-contract', '@repo/design-tokens', '@repo/ui-web'],
  },
  test: {
    environment: 'jsdom',
    globals: true,
    setupFiles: ['./test/setup.ts'],
    include: ['src/**/*.{test,spec}.{ts,tsx}', 'test/**/*.{test,spec}.{ts,tsx}'],
    exclude: ['src/**/*.browser.test.tsx'],
    // This package's tests run beside the API jest suite and agent-hub vitest.
    // Leaving maxWorkers at the CPU count let those runners oversubscribe a
    // 4-core CI machine. Two workers overlap files without taking every core.
    maxWorkers: 2,
    // Vitest's default 300ms marks ordinary tests once the runner is busy.
    // 1s is still 5x under the 5000ms timeout, so a slow test is printed
    // while it is still passing.
    slowTestThreshold: 1_000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'text-summary', 'html', 'lcov'],
      // Mirror the API thresholds so CI fails fast when coverage regresses.
      thresholds: {
        statements: 60,
        branches: 50,
        functions: 60,
        lines: 60,
      },
      exclude: ['src/main.tsx', 'src/**/*.d.ts', 'src/styles/**', 'src/lib/gradients.ts'],
    },
  },
});
