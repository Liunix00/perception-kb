
// 构建：主进程与 preload 用 esbuild 打成 CJS，界面用 Vite 打包。
// 产物在 dist/main 与 dist/renderer，electron-builder 直接打包 dist/。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { build as viteBuild } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');

fs.rmSync(dist, { recursive: true, force: true });

await build({
  entryPoints: [path.join(root, 'electron/main.ts'), path.join(root, 'electron/preload.ts')],
  outdir: path.join(dist, 'main'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
  logLevel: 'warning',
});

await viteBuild({ root, configFile: path.join(root, 'vite.config.mts'), logLevel: 'warn' });

const { buildCli } = await import('./build-cli.mjs');
await buildCli();

console.log('构建完成：dist/main、dist/renderer、dist/cli');
