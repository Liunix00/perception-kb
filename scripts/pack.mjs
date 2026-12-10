// 一键打包：图标（源文件有改动时）→ 构建 dist → electron-builder → 列出产物。
//
// 用法：
//   npm run dist            两个平台
//   npm run dist:mac        只打 macOS
//   npm run dist:win        只打 Windows
//   node scripts/pack.mjs [mac|win|all] [--clean]
//
// 选项：
//   --clean   打包前清空 release/
//
// 直接运行（不经过 npm）时，会把 .npmrc 里的镜像设置传给 electron-builder。
// 两个平台分两次 electron-builder 依次进行：一次调用同时打两个平台时，
// 磁盘映像（dmg）环节偶尔会互相等待而卡住。
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUILD = path.join(ROOT, 'build');
const RELEASE = path.join(ROOT, 'release');
const HEARTBEAT_MS = 5 * 60 * 1000;

const argv = process.argv.slice(2);
const flags = argv.filter((a) => a.startsWith('-'));
const targets = argv.filter((a) => !a.startsWith('-'));
const platform = targets[0] ?? 'all';

if (flags.some((f) => f !== '--clean') || targets.length > 1 || !['mac', 'win', 'all'].includes(platform)) {
  console.error('用法：node scripts/pack.mjs [mac|win|all] [--clean]');
  process.exit(2);
}

class StepError extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

/**
 * 跑一个子进程并等待结束。子进程运行期间每 5 分钟提示一次“仍在进行”，
 * 这样长时间没有输出的步骤不会被误认为卡死。失败时抛出 StepError。
 */
function step(title, command, args, env = {}) {
  return new Promise((resolve, reject) => {
    console.log('\n▶ ' + title);
    const startedAt = Date.now();
    const child = spawn(command, args, { cwd: ROOT, stdio: 'inherit', env: { ...process.env, ...env } });
    const beat = setInterval(() => {
      const minutes = Math.round((Date.now() - startedAt) / 60000);
      console.log('  … ' + title + '仍在进行（已 ' + minutes + ' 分钟）');
    }, HEARTBEAT_MS);
    const done = (error) => {
      clearInterval(beat);
      if (error) reject(error);
      else {
        console.log('  ' + title + '完成，用时 ' + Math.round((Date.now() - startedAt) / 1000) + ' 秒');
        resolve();
      }
    };
    child.on('error', (err) => done(new StepError(title + '失败：' + err.message, 1)));
    child.on('close', (code, signal) => {
      if (code === 0) done();
      else if (signal) done(new StepError(title + '失败（被信号 ' + signal + ' 终止）', 1));
      else done(new StepError(title + '失败（退出码 ' + code + '）', code ?? 1));
    });
  });
}

/** .npmrc 里的下载镜像 → electron-builder 与 @electron/get 认识的环境变量（已设置的优先）。 */
function mirrorEnv() {
  const env = {};
  const file = path.join(ROOT, '.npmrc');
  if (!fs.existsSync(file)) return env;
  const set = (key, value) => {
    if (process.env[key] === undefined) env[key] = value;
  };
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = /^\s*(electron_mirror|electron_builder_binaries_mirror)\s*=\s*(.+?)\s*$/.exec(line);
    if (!m) continue;
    if (m[1] === 'electron_mirror') {
      set('npm_config_electron_mirror', m[2]);
      set('ELECTRON_MIRROR', m[2]);
    } else {
      set('npm_config_electron_builder_binaries_mirror', m[2]);
      set('NPM_CONFIG_ELECTRON_BUILDER_BINARIES_MIRROR', m[2]);
      set('ELECTRON_BUILDER_BINARIES_MIRROR', m[2]);
    }
  }
  return env;
}

/** icon.svg 的内容与上次生成图标时记录的是否一致。 */
function iconsStale() {
  const svg = path.join(BUILD, 'icon.svg');
  const stamp = path.join(BUILD, 'icon.svg.sha256');
  if (!fs.existsSync(svg) || !fs.existsSync(stamp)) return true;
  const recorded = fs.readFileSync(stamp, 'utf8').trim().split(/\s+/)[0];
  const current = crypto.createHash('sha256').update(fs.readFileSync(svg)).digest('hex');
  return recorded !== current;
}

function mb(bytes) {
  return (bytes / 1024 / 1024).toFixed(1) + ' MB';
}

const builderCli = path.join(ROOT, 'node_modules', 'electron-builder', 'cli.js');
if (!fs.existsSync(builderCli)) {
  console.error('没有找到 node_modules，请先运行 npm install。');
  process.exit(1);
}

async function main() {
  if (iconsStale()) {
    const electron = (await import('electron')).default;
    await step('重新生成图标（build/icon.svg 有改动）', electron, [path.join(ROOT, 'scripts', 'make-icons.mjs')]);
    if (process.platform !== 'darwin') console.log('  icon.icns 只能在 macOS 上生成，当前沿用仓库里的版本。');
  }

  await step('构建 dist', process.execPath, [path.join(ROOT, 'scripts', 'build.mjs')]);

  if (flags.includes('--clean')) {
    console.log('\n▶ 清空 release/');
    fs.rmSync(RELEASE, { recursive: true, force: true });
  }

  // 平台依次打包：mac → win。
  const jobs =
    platform === 'all'
      ? [
          ['mac', '--mac', '打包 macOS'],
          ['win', '--win', '打包 Windows'],
        ]
      : platform === 'mac'
        ? [['mac', '--mac', '打包 macOS']]
        : [['win', '--win', '打包 Windows']];
  for (const [, flag, title] of jobs) {
    await step(title, process.execPath, [builderCli, flag, '--publish', 'never'], mirrorEnv());
  }

  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const appName = pkg.productName + '.app';

  if (process.platform === 'darwin' && platform !== 'win' && fs.existsSync(RELEASE)) {
    for (const entry of fs.readdirSync(RELEASE, { withFileTypes: true })) {
      const app = path.join(RELEASE, entry.name, appName);
      if (!entry.isDirectory() || !entry.name.startsWith('mac') || !fs.existsSync(app)) continue;
      const res = spawnSync('codesign', ['-v', '--deep', '--strict', app], { encoding: 'utf8' });
      const detail = (res.stderr || '').trim().split('\n')[0];
      console.log(
        res.status === 0
          ? '  签名校验通过：' + entry.name + '/' + appName
          : '  ⚠ 签名校验未通过：' + entry.name + '/' + appName + (detail ? '（' + detail + '）' : ''),
      );
    }
  }

  const prefix = pkg.productName + '-' + pkg.version + '-';
  const exts = jobs.map(([name]) => (name === 'mac' ? '.dmg' : '.exe'));
  const artifacts = fs.existsSync(RELEASE)
    ? fs
        .readdirSync(RELEASE)
        .filter((f) => f.startsWith(prefix) && exts.some((ext) => f.endsWith(ext)))
        .sort()
    : [];
  if (artifacts.length === 0) throw new StepError('没有找到产物：' + RELEASE, 1);
  console.log('\n✔ 打包完成，产物在 ' + RELEASE + '：');
  for (const file of artifacts) console.log('  ' + file + '  ' + mb(fs.statSync(path.join(RELEASE, file)).size));

  const missing = exts.filter((ext) => !artifacts.some((f) => f.endsWith(ext)));
  if (missing.length > 0) throw new StepError('缺少产物：' + missing.join('、'), 1);
}

try {
  await main();
} catch (err) {
  console.error('\n✖ ' + (err instanceof StepError ? err.message : (err && err.stack) || String(err)));
  process.exit(err instanceof StepError ? err.code : 1);
}
