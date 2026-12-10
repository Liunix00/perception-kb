
// 端到端测试的公共部分：用 Playwright 拉起打包后的 Electron 应用。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { _electron as electron } from 'playwright';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const TMP = path.join(ROOT, 'tests/.tmp/e2e');

/**
 * 启动应用。libraryDir 为空时停在欢迎页。
 * 返回 { app, page, logs }，logs 收集界面控制台输出与未捕获异常。
 */
export async function launchApp({ libraryDir = null, userDataDir, env = {}, size = { width: 1440, height: 900 } } = {}) {
  // 设置 KB_PACKAGED_APP（打包后可执行文件的路径）时，测的是打包产物而不是开发目录。
  const packaged = process.env.KB_PACKAGED_APP;
  const args = packaged ? [] : [ROOT];
  if (libraryDir) args.push(libraryDir);
  const app = await electron.launch({
    args,
    cwd: ROOT,
    ...(packaged ? { executablePath: packaged } : {}),
    env: { ...process.env, KB_USER_DATA: userDataDir, ...env },
    timeout: 60000,
  });
  const page = await app.firstWindow();
  const logs = [];
  page.on('console', (m) => logs.push({ type: m.type(), text: m.text() }));
  page.on('pageerror', (e) => logs.push({ type: 'pageerror', text: String(e) }));
  // 固定内容区尺寸，测试结果不受屏幕大小影响。
  await app.evaluate(({ BrowserWindow }, s) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (win) win.setContentSize(s.width, s.height);
  }, size);
  return { app, page, logs };
}

/**
 * 把主进程里的“选择目录/文件”对话框换成按顺序返回的预设结果。
 * 只替换系统对话框本身，其余流程（IPC、落盘）仍走真实代码。
 */
export async function stubOpenDialogs(app, queue) {
  await app.evaluate(({ dialog }, q) => {
    const pending = q.slice();
    dialog.showOpenDialog = async () => {
      const next = pending.shift();
      if (next === undefined) return { canceled: true, filePaths: [] };
      return { canceled: false, filePaths: Array.isArray(next) ? next : [next] };
    };
  }, queue);
}

let fixturesPromise = null;

/** 把 tests/e2e/fixtures.ts 打包后载入。 */
export function loadFixtures() {
  if (!fixturesPromise) {
    fixturesPromise = (async () => {
      const outfile = path.join(TMP, 'fixtures.mjs');
      fs.mkdirSync(TMP, { recursive: true });
      await build({
        entryPoints: [path.join(ROOT, 'tests/e2e/fixtures.ts')],
        bundle: true,
        platform: 'node',
        format: 'esm',
        outfile,
        logLevel: 'warning',
      });
      return import(pathToFileURL(outfile).href);
    })();
  }
  return fixturesPromise;
}

export function freshDir(name) {
  const dir = path.join(TMP, name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
