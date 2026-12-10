
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { withCopySuffix } from './paths';

export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, null, 2) + '\n';
}

export function readText(abs: string): string | null {
  try {
    return fs.readFileSync(abs, 'utf8');
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

export function exists(abs: string): boolean {
  try {
    fs.lstatSync(abs);
    return true;
  } catch {
    return false;
  }
}

export function statSafe(abs: string): fs.Stats | null {
  try {
    return fs.lstatSync(abs);
  } catch {
    return null;
  }
}

export function isDirectory(abs: string): boolean {
  const st = statSafe(abs);
  return !!st && st.isDirectory();
}

export function listDirSafe(abs: string): fs.Dirent[] {
  try {
    return fs.readdirSync(abs, { withFileTypes: true });
  } catch {
    return [];
  }
}

function tempNameFor(base: string): string {
  return '.' + base + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
}

/** App 自己的临时文件，以及其他程序的临时文件。 */
export function isTempName(name: string): boolean {
  return name.endsWith('.tmp') || name.startsWith('~$');
}

/** 扫描主题目录时跳过的名称：临时文件、操作系统文件、清单本身。 */
export function isIgnoredName(name: string): boolean {
  return (
    isTempName(name) ||
    name === '.DS_Store' ||
    name === 'Thumbs.db' ||
    name === 'desktop.ini' ||
    name === 'catalog.json'
  );
}

const TRANSIENT_RENAME_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * 改名覆盖。Windows 上杀毒软件或索引服务可能短暂占用目标文件，改名会报 EPERM / EBUSY；
 * 这种情况稍等再试，其余错误立即抛出。
 */
function renameWithRetry(from: string, to: string): void {
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (attempt >= 4 || !code || !TRANSIENT_RENAME_CODES.has(code)) throw err;
      sleepSync(25 * (attempt + 1));
    }
  }
}

/** 先写临时文件并落盘，再改名覆盖，避免半截文件。 */
export function writeFileAtomic(abs: string, content: string | Buffer): void {
  const dir = path.dirname(abs);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, tempNameFor(path.basename(abs)));
  let fd: number | null = null;
  try {
    fd = fs.openSync(tmp, 'wx');
    fs.writeFileSync(fd, content);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    renameWithRetry(tmp, abs);
  } catch (err) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        /* 忽略 */
      }
    }
    try {
      fs.unlinkSync(tmp);
    } catch {
      /* 忽略 */
    }
    throw err;
  }
}

export function writeJsonAtomic(abs: string, value: unknown): void {
  writeFileAtomic(abs, canonicalJson(value));
}

export function removeIfExists(abs: string): void {
  try {
    fs.unlinkSync(abs);
  } catch (err: unknown) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}

/** 目录是否为空（忽略临时文件）。 */
export function isDirEmpty(abs: string): boolean {
  const entries = listDirSafe(abs);
  return entries.every((e) => isTempName(e.name));
}

export function removeDirIfEmpty(abs: string): boolean {
  try {
    fs.rmdirSync(abs);
    return true;
  } catch {
    return false;
  }
}

/** 不覆盖的复制；目标已存在时抛出 EEXIST。 */
export function copyFileNoOverwrite(src: string, dest: string): void {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(src, dest, fs.constants.COPYFILE_EXCL);
}

export function uniqueDestName(dir: string, name: string): string {
  if (!exists(path.join(dir, name))) return name;
  for (let n = 2; n < 10000; n++) {
    const candidate = withCopySuffix(name, n);
    if (!exists(path.join(dir, candidate))) return candidate;
  }
  throw new Error('同名文件过多，无法生成不冲突的名称：' + name);
}

export interface FingerprintCacheEntry {
  size: number;
  mtimeMs: number;
  fp: string;
}

const FULL_HASH_LIMIT = 8 * 1024 * 1024;
const SAMPLE = 64 * 1024;

/** 内容指纹。小文件全文哈希；大文件用大小、修改时间与首尾采样，避免每次打开都读完整个文件。 */
export function fingerprintFile(abs: string, st: fs.Stats, cache?: Map<string, FingerprintCacheEntry>, cacheKey?: string): string {
  if (cache && cacheKey) {
    const hit = cache.get(cacheKey);
    if (hit && hit.size === st.size && hit.mtimeMs === st.mtimeMs) return hit.fp;
  }
  let fp: string;
  if (st.size <= FULL_HASH_LIMIT) {
    try {
      const h = crypto.createHash('sha1');
      h.update(fs.readFileSync(abs));
      fp = 'sha1:' + h.digest('hex');
    } catch {
      // 文件正被占用或刚被移走：退回大小与修改时间，下次扫描再算
      fp = 'meta:' + st.size + ':' + st.mtimeMs;
    }
  } else {
    const h = crypto.createHash('sha1');
    const fd = fs.openSync(abs, 'r');
    try {
      const head = Buffer.alloc(Math.min(SAMPLE, st.size));
      const tail = Buffer.alloc(Math.min(SAMPLE, st.size));
      fs.readSync(fd, head, 0, head.length, 0);
      fs.readSync(fd, tail, 0, tail.length, Math.max(0, st.size - tail.length));
      h.update(head);
      h.update(tail);
    } finally {
      fs.closeSync(fd);
    }
    h.update(String(st.size) + ':' + String(st.mtimeMs));
    fp = 'smp:' + h.digest('hex');
  }
  if (cache && cacheKey) cache.set(cacheKey, { size: st.size, mtimeMs: st.mtimeMs, fp });
  return fp;
}

/** 依赖与构建产物目录：复制工程和浏览文件树时默认跳过或折叠。 */
export const HEAVY_DIRS = new Set([
  '.git',
  '.svn',
  '.hg',
  'node_modules',
  '.venv',
  'venv',
  'env',
  '__pycache__',
  '.mypy_cache',
  '.pytest_cache',
  '.tox',
  '.gradle',
  '.idea',
  '.vscode',
  'build',
  'dist',
  'out',
  'target',
  'Debug',
  'Release',
  'bin',
  'obj',
  '.cache',
  '.next',
  '.nuxt',
  'coverage',
  'CMakeFiles',
]);

const PROJECT_MARKERS = [
  'README',
  'README.md',
  'README.txt',
  'readme.md',
  'package.json',
  'pyproject.toml',
  'requirements.txt',
  'setup.py',
  'CMakeLists.txt',
  'Makefile',
  'Cargo.toml',
  'go.mod',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  '*.sln',
  '*.csproj',
  '*.xcodeproj',
  '*.pro',
  'Dockerfile',
  'docker-compose.yml',
];

/** 目录是否疑似一个工程（可由用户改判）。 */
export function looksLikeProject(abs: string): boolean {
  const names = new Set(listDirSafe(abs).map((e) => e.name));
  return PROJECT_MARKERS.some((m) => {
    if (m.startsWith('*')) {
      const ext = m.slice(1).toLowerCase();
      for (const n of names) if (n.toLowerCase().endsWith(ext)) return true;
      return false;
    }
    return names.has(m);
  });
}

/** 库内不纳入版本管理的系统目录名。 */
export const LOCAL_DIR_NAME = '.local';
