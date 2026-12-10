// 批次回执与写入锁：都放在库的 .local/ 下（本机内容，不随 Git 交接）。

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { LOCAL_DIR } from '../../electron/core/library';
import { readText, writeFileAtomic } from '../../electron/core/fsutil';
import type { OpEntry } from '../../electron/core/types';
import { CliError } from './errors';
import { sha256Hex } from './hash';
import type { Opened } from './library';

export type ReceiptStatus = 'pending' | 'applied' | 'undone';

export interface ReceiptCopy {
  src: string;
  /** 相对库根。 */
  dest: string;
  size: number;
  fingerprint: string;
}

export interface Receipt {
  schemaVersion: 1;
  batchId: string;
  batchHash: string;
  taskId: string;
  libraryId: string;
  libraryRoot: string;
  status: ReceiptStatus;
  operationId: string | null;
  refs: Record<string, string>;
  baseRevision: string;
  /** 应用完成后的库 revision；撤销后保持不变。 */
  revision: string | null;
  planHash: string;
  previewTokenDigest: string;
  createdAt: string;
  appliedAt: string | null;
  undoneAt: string | null;
  copies: ReceiptCopy[];
  createdDirs: string[];
}

const RECEIPT_DIR = 'batches';
const LOCK_FILE = 'cli-lock';
/** 锁文件读不出来时，这么新就当作有人正在写。 */
const LOCK_GRACE_MS = 5000;

export function receiptPath(root: string, batchId: string): string {
  return path.join(root, LOCAL_DIR, RECEIPT_DIR, sha256Hex(batchId).slice(0, 32) + '.json');
}

export function readReceipt(root: string, batchId: string): Receipt | null {
  const file = receiptPath(root, batchId);
  const text = readText(file);
  if (text === null) return null;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (err) {
    throw new CliError('IO_ERROR', `批次回执文件损坏：${file}`, { path: file, detail: (err as Error).message });
  }
  const receipt = value as Receipt;
  if (!receipt || typeof receipt.batchId !== 'string') {
    throw new CliError('IO_ERROR', `批次回执文件内容不对：${file}`, { path: file });
  }
  return receipt;
}

export function writeReceipt(root: string, receipt: Receipt): void {
  writeFileAtomic(receiptPath(root, receipt.batchId), JSON.stringify(receipt, null, 2) + '\n');
}

export function deleteReceipt(root: string, batchId: string): void {
  try {
    fs.unlinkSync(receiptPath(root, batchId));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
}

export interface ReceiptState {
  effectiveStatus: ReceiptStatus;
  entry: OpEntry | null;
  entryWhere: 'pending' | 'undo' | 'redo' | null;
  invalid: boolean;
  invalidReason: string | null;
  diagnosis: { code: string; message: string; nextStep: string } | null;
}

function findEntry(opened: Opened, receipt: Receipt): { entry: OpEntry | null; where: 'pending' | 'undo' | 'redo' | null } {
  const data = opened.journal.data;
  const byId = (e: OpEntry | null | undefined): boolean => !!e && receipt.operationId != null && e.id === receipt.operationId;
  const byBatch = (e: OpEntry | null | undefined): boolean => !!e && e.meta?.batchId === receipt.batchId;
  const scan = (pred: (e: OpEntry | null | undefined) => boolean) => {
    if (pred(data.pending)) return { entry: data.pending as OpEntry, where: 'pending' as const };
    for (const e of data.undo) if (pred(e)) return { entry: e, where: 'undo' as const };
    for (const e of data.redo) if (pred(e)) return { entry: e, where: 'redo' as const };
    return null;
  };
  return scan(byId) ?? scan(byBatch) ?? { entry: null, where: null };
}

/** 回执记录的状态与本机日志对账后的实际状态。查询与撤销都只读它。 */
export function resolveReceiptState(opened: Opened, receipt: Receipt): ReceiptState {
  const { entry, where } = findEntry(opened, receipt);
  const invalid = !!entry?.invalid;
  const invalidReason = entry?.invalidReason ?? null;
  let effectiveStatus: ReceiptStatus = receipt.status;
  let diagnosis: ReceiptState['diagnosis'] = null;

  if (receipt.status === 'pending') {
    if (where === 'pending') {
      diagnosis = {
        code: 'interrupted',
        message: '批次写入被中断，库内留有未确认完成的操作。',
        nextStep: '在桌面端打开该库完成恢复（自动补完或回退），再运行 batch get 确认结果。',
      };
    } else if (where === 'undo') {
      effectiveStatus = 'applied';
      diagnosis = {
        code: 'recovered-forward',
        message: '中断的写入已由恢复流程补完，批次已完整应用。',
        nextStep: '可用 batch undo 撤销，或直接使用当前结果。',
      };
    } else {
      effectiveStatus = 'undone';
      diagnosis = {
        code: 'recovered-backward',
        message: '中断的写入已由恢复流程回退，库内没有这批内容。',
        nextStep: '确认无误后重新预览并应用（同一 batchId 可以再次使用）。',
      };
    }
  } else if (receipt.status === 'applied') {
    if (where === 'redo') {
      effectiveStatus = 'undone';
      diagnosis = {
        code: 'undone-outside-cli',
        message: '该批次已被撤销（记录在重做栈里），不是由 batch undo 执行的。',
        nextStep: '如需恢复，请在桌面端重做，或重新发布新批次。',
      };
    } else if (where === null) {
      diagnosis = {
        code: 'entry-missing',
        message: '回执记为已应用，但本机撤销历史里找不到这笔操作（历史可能已清理）。',
        nextStep: '以库内实际内容为准；命令行无法撤销这笔批次。',
      };
    } else if (invalid) {
      diagnosis = {
        code: 'entry-invalid',
        message: '该批次的撤销记录已失效：' + (invalidReason ?? ''),
        nextStep: '命令行不会撤销它，请人工核对库内内容。',
      };
    }
  } else if (where === 'undo' || where === 'pending') {
    effectiveStatus = 'applied';
    diagnosis = {
      code: 'undone-record-moved',
      message: '回执记为已撤销，但这笔操作又回到了撤销栈（可能被重做）。',
      nextStep: '以 effectiveStatus 与库内实际内容为准。',
    };
  }

  return { effectiveStatus, entry, entryWhere: where, invalid, invalidReason, diagnosis };
}

// ---------- 写入锁 ----------

export interface LockInfo {
  held: boolean;
  pid: number;
  since: string;
  command: string;
  stale: boolean;
}

export interface LockHandle {
  path: string;
  token: string;
  pid: number;
}

interface LockRecord {
  pid: number;
  startedAt: string;
  command: string;
  token: string;
}

function lockPath(root: string): string {
  return path.join(root, LOCAL_DIR, LOCK_FILE);
}

function pidAlive(pid: number): boolean {
  if (pid <= 0) return false;
  if (pid === process.pid) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function readLock(file: string): { record: LockRecord | null; unreadable: boolean; mtimeMs: number } {
  let mtimeMs = 0;
  try {
    mtimeMs = fs.statSync(file).mtimeMs;
  } catch {
    return { record: null, unreadable: false, mtimeMs: 0 };
  }
  const text = readText(file);
  if (text === null) return { record: null, unreadable: false, mtimeMs };
  try {
    const value = JSON.parse(text) as LockRecord;
    if (value && typeof value.pid === 'number') return { record: value, unreadable: false, mtimeMs };
  } catch {
    /* 落到 unreadable */
  }
  return { record: null, unreadable: true, mtimeMs };
}

/** 只读查看锁状态；不创建任何文件。 */
export function inspectLock(root: string): LockInfo | null {
  const file = lockPath(root);
  const { record, unreadable, mtimeMs } = readLock(file);
  if (!record && !unreadable) return null;
  if (unreadable) {
    const fresh = Date.now() - mtimeMs < LOCK_GRACE_MS;
    return { held: fresh, pid: -1, since: new Date(mtimeMs).toISOString(), command: '', stale: !fresh };
  }
  const alive = pidAlive((record as LockRecord).pid);
  return {
    held: alive,
    pid: (record as LockRecord).pid,
    since: (record as LockRecord).startedAt,
    command: (record as LockRecord).command,
    stale: !alive,
  };
}

/** 按库根串行：拿不到锁就报 BUSY；失效的锁（进程已不在）可以接管。 */
export function acquireLock(root: string, command: string): LockHandle {
  const file = lockPath(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const { record, unreadable, mtimeMs } = readLock(file);
    if (record || unreadable) {
      const alive = record ? pidAlive(record.pid) : Date.now() - mtimeMs < LOCK_GRACE_MS;
      if (alive) {
        throw new CliError('BUSY', record ? `库正在被另一个命令行写入占用（pid ${record.pid}）` : '库正在被另一个进程写入（锁文件刚被写入）', {
          pid: record?.pid ?? null,
          since: record?.startedAt ?? new Date(mtimeMs).toISOString(),
          command: record?.command ?? '',
          nextStep: '等对方结束后重试；确认没有其他 wmind 写入进程再试。',
        });
      }
      try {
        fs.unlinkSync(file);
      } catch {
        /* 下一轮重读 */
      }
    }
    const token = crypto.randomBytes(8).toString('hex');
    try {
      const fd = fs.openSync(file, 'wx');
      try {
        fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), command, token }));
      } finally {
        fs.closeSync(fd);
      }
      return { path: file, token, pid: process.pid };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
        throw new CliError('IO_ERROR', `无法创建写入锁：${(err as Error).message}`, { path: file });
      }
    }
  }
  throw new CliError('BUSY', '拿不到写入锁：锁文件反复被其他进程占用', { path: file, nextStep: '稍后重试' });
}

export function releaseLock(handle: LockHandle): void {
  try {
    const text = readText(handle.path);
    if (text === null) return;
    const value = JSON.parse(text) as LockRecord;
    if (value && value.token === handle.token) fs.unlinkSync(handle.path);
  } catch {
    /* 释放失败不影响结果：锁里的进程号已失效，下一次会被接管 */
  }
}
