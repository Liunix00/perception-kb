// 命令行入口打包：cli/src/main.ts → dist/cli/wmind.cjs（Node 平台、CJS、依赖全部内联）。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export async function buildCli() {
  await build({
    entryPoints: [path.join(root, 'cli/src/main.ts')],
    outfile: path.join(root, 'dist/cli/wmind.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    logLevel: 'warning',
    banner: { js: '/* wmind CLI：由 scripts/build-cli.mjs 生成，请勿手改。 */' },
  });
}

const invokedDirectly = process.argv[1] ? path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) : false;
if (invokedDirectly) {
  await buildCli();
  console.log('构建完成：dist/cli/wmind.cjs');
}
