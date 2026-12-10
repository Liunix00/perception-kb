
// 开发：先打包主进程与 preload，再启动 Vite 开发服务器，最后拉起 Electron。
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { createServer } from 'vite';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

await build({
  entryPoints: [path.join(root, 'electron/main.ts'), path.join(root, 'electron/preload.ts')],
  outdir: path.join(root, 'dist/main'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  external: ['electron'],
  logLevel: 'warning',
});

const server = await createServer({ root, configFile: path.join(root, 'vite.config.mts') });
await server.listen();
const url = server.resolvedUrls?.local[0];
if (!url) throw new Error('Vite 开发服务器没有给出地址');

const electron = (await import('electron')).default;
const child = spawn(electron, [root, ...process.argv.slice(2)], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, VITE_DEV_SERVER_URL: url },
});

child.on('exit', async (code) => {
  await server.close();
  process.exit(code ?? 0);
});
