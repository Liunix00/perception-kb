// 打开库：只读入口（不修补、不登记、不恢复、不启动监测），以及可写性判断。

import fs from 'node:fs';
import path from 'node:path';
import { Library, MAP_FILE, isLibraryDir } from '../../electron/core/library';
import { Journal } from '../../electron/core/journal';
import { Session } from '../../electron/core/session';
import { FORMAT_VERSION, type Problem } from '../../electron/core/types';
import { readText, statSafe } from '../../electron/core/fsutil';
import { CliError, type ErrorCode } from './errors';

export interface Blocker {
  code: 'read-only' | 'health-error' | 'pending-repairs' | 'pending-transaction';
  /** 这条阻塞对应的对外错误码。 */
  errorCode: ErrorCode;
  message: string;
  nextStep: string;
  [key: string]: unknown;
}

export interface Opened {
  /** 解析后的绝对库根（真实路径）。 */
  root: string;
  lib: Library;
  journal: Journal;
  session: Session;
  /** map.json 里读到的格式版本；读不出来时为 null。 */
  formatVersion: number | null;
}

export function realPath(p: string): string {
  try {
    return fs.realpathSync.native(p);
  } catch {
    try {
      return fs.realpathSync(p);
    } catch {
      return path.resolve(p);
    }
  }
}

export function samePath(a: string, b: string): boolean {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function readMapInfo(root: string): { formatVersion: number | null; libraryId: string | null } {
  const text = readText(path.join(root, MAP_FILE));
  if (text === null) return { formatVersion: null, libraryId: null };
  try {
    const value = JSON.parse(text) as Record<string, unknown>;
    return {
      formatVersion: typeof value.formatVersion === 'number' ? value.formatVersion : null,
      libraryId: typeof value.libraryId === 'string' ? value.libraryId : null,
    };
  } catch {
    return { formatVersion: null, libraryId: null };
  }
}

/** 确认路径存在、是目录、是库、且格式版本受支持。不读业务数据。 */
export function resolveLibraryRoot(arg: string): string {
  if (!arg || !arg.trim() || !path.isAbsolute(arg)) {
    throw new CliError('INVALID_ARGUMENT', `--library 必须是绝对路径：${arg}`, { flag: 'library', library: arg });
  }
  const root = path.resolve(arg);
  const st = statSafe(root);
  if (!st) {
    throw new CliError('LIBRARY_NOT_FOUND', `库目录不存在：${root}`, {
      libraryRoot: root,
      reason: 'not-found',
      nextStep: '确认 --library 指向的目录存在',
    });
  }
  if (!st.isDirectory()) {
    throw new CliError('LIBRARY_NOT_FOUND', `库路径不是目录：${root}`, { libraryRoot: root, reason: 'not-a-directory' });
  }
  if (!isLibraryDir(root)) {
    throw new CliError('LIBRARY_NOT_FOUND', `该目录不是知识库（缺少 map.json）：${root}`, {
      libraryRoot: root,
      reason: 'not-a-library',
      nextStep: '确认路径是库根目录；新建库在桌面端完成',
    });
  }
  const info = readMapInfo(root);
  if (info.formatVersion !== null && info.formatVersion > FORMAT_VERSION) {
    throw new CliError('LIBRARY_UNSUPPORTED', `库格式版本 ${info.formatVersion} 高于命令行支持的版本 ${FORMAT_VERSION}`, {
      libraryRoot: root,
      formatVersion: info.formatVersion,
      supportedFormatVersion: FORMAT_VERSION,
      nextStep: '升级 perception-kb 后再操作该库',
    });
  }
  return root;
}

/**
 * 以只读方式打开库：加载阶段发现的修补只留在内存里，不写回磁盘；
 * 不恢复待完成事务，不启动文件监测。写入命令在持锁后调用它取得最新状态。
 */
export function openLibraryAt(root: string): Opened {
  let lib: Library;
  try {
    lib = Library.open(root, { repair: false });
  } catch (err) {
    throw new CliError('IO_ERROR', `读取库失败：${(err as Error).message}`, { libraryRoot: root });
  }
  lib.scanAll();
  const journal = new Journal(lib.rootDir);
  const session = new Session();
  session.lib = lib;
  session.journal = journal;
  return { root: realPath(lib.rootDir), lib, journal, session, formatVersion: readMapInfo(root).formatVersion };
}

export function openLibrary(arg: string): Opened {
  return openLibraryAt(resolveLibraryRoot(arg));
}

export function errorProblems(o: Opened): Problem[] {
  return o.lib.problems.filter((p) => p.severity === 'error');
}

/** 库是否还能被解释（map.json 与总根节点可用）。只读查询要求它为真。 */
export function interpretable(o: Opened): boolean {
  return !o.lib.readOnly && !!o.lib.map.rootNodeId && o.lib.nodes.has(o.lib.map.rootNodeId);
}

/** 令 writeReady 为假的原因。 */
export function writeBlockers(o: Opened): Blocker[] {
  const out: Blocker[] = [];
  const { lib, journal } = o;
  if (lib.readOnly) {
    out.push({
      code: 'read-only',
      errorCode: 'LIBRARY_UNHEALTHY',
      message: '库存在无法识别或无法写入的结构问题，已暂停写入。',
      nextStep: '查看 problems，并在桌面端“库体检”中处理。',
    });
  }
  const errors = errorProblems(o);
  if (errors.length) {
    out.push({
      code: 'health-error',
      errorCode: 'LIBRARY_UNHEALTHY',
      message: `库体检有 ${errors.length} 个严重问题。`,
      problemIds: errors.map((p) => p.id),
      nextStep: '在桌面端“库体检”中处理后再写入。',
    });
  }
  const repairs = lib.pendingRepairs;
  if (repairs.length) {
    out.push({
      code: 'pending-repairs',
      errorCode: 'LIBRARY_UNHEALTHY',
      message: `有 ${repairs.length} 处元数据需要修补（目录重新定位或重建空清单），命令行不自动修补。`,
      paths: repairs.map((r) => r.rel),
      nextStep: '在桌面端打开该库完成修补后再写入。',
    });
  }
  if (journal.data.pending) {
    out.push({
      code: 'pending-transaction',
      errorCode: 'RECOVERY_REQUIRED',
      message: '有一笔未确认完成的操作需要恢复：' + (journal.data.pending.label ?? ''),
      operationId: journal.data.pending.id,
      direction: journal.data.pendingDirection,
      nextStep: '在桌面端打开该库完成恢复（会自动补完或回退），再重新运行 status。',
    });
  }
  return out;
}
