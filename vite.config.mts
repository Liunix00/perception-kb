
import fs from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/** 把 pdf.js 的 CMap 与标准字体复制到输出目录，供预览未内嵌字体的 PDF。 */
function copyPdfAssets(): Plugin {
  return {
    name: 'copy-pdf-assets',
    apply: 'build',
    closeBundle() {
      const from = path.resolve('node_modules/pdfjs-dist');
      const to = path.resolve('dist/renderer');
      for (const dir of ['cmaps', 'standard_fonts']) {
        fs.cpSync(path.join(from, dir), path.join(to, dir), { recursive: true });
      }
    },
  };
}

export default defineConfig({
  // 打包后的界面经 app://kb/ 加载，相对路径保证资源能正确解析。
  base: './',
  plugins: [react(), copyPdfAssets()],
  build: {
    outDir: 'dist/renderer',
    emptyOutDir: true,
    chunkSizeWarningLimit: 4000,
  },
  server: { port: 5173, strictPort: true },
});
