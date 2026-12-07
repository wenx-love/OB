import { defineConfig } from 'vite';
import { basename, resolve } from 'node:path';
import { readFileSync } from 'node:fs';

export default defineConfig({
  resolve: {
    alias: {
      '@core': resolve(__dirname, 'src/core'),
      '@types': resolve(__dirname, 'src/types'),
    },
  },
  worker: { format: 'es' },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'chrome120',
    minify: false,
    commonjsOptions: {
      include: [/node_modules/],
    },
    rollupOptions: {
      input: {
        background: resolve(__dirname, 'src/extension/background.ts'),
        devtools: resolve(__dirname, 'src/extension/devtools/devtools.ts'),
        panel: resolve(__dirname, 'src/extension/devtools/panel.ts'),
        'panel-early': resolve(__dirname, 'src/extension/devtools/panel-early.ts'),
        sandbox: resolve(__dirname, 'src/extension/sandbox/sandbox.ts'),
        // 2026-12-07 指令 B：「导出这一轮」的导出窗口（扩展自己的顶层页面，选目录、写文件）
        'ruishu-export': resolve(__dirname, 'src/extension/devtools/ruishu-export.ts'),
      },
      output: {
        entryFileNames: '[name].js',
        chunkFileNames: 'chunks/[name]-[hash].js',
        assetFileNames: 'chunks/[name][extname]',
        format: 'es',
      },
    },
  },
  plugins: [
    {
      name: 'copy-extension-files',
      apply: 'build',
      generateBundle() {
        const ext = resolve(__dirname, 'src/extension');
        const files = ['manifest.json', 'devtools/devtools.html', 'devtools/panel.html',
          'devtools/panel.css', 'devtools/panel-layout.css', 'sandbox/sandbox.html', 'devtools/ruishu-export.html'];
        for (const file of files) {
          this.emitFile({ type: 'asset', fileName: basename(file), source: readFileSync(resolve(ext, file)) });
        }
        const png = Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
          'base64',
        );
        for (const s of [16, 48, 128]) {
          this.emitFile({ type: 'asset', fileName: `icon${s}.png`, source: png });
        }
      },
    },
  ],
  test: {
    globals: true,
    include: ['test/**/*.test.ts'],
  },
});
