
// 本机操作日志：撤销与重做历史，以及尚未确认完成的操作。
// 文件位于库的 .local/ 目录，不随 Git 交接。

import path from 'node:path';
import { LOCAL_DIR } from './library';
import { readText, writeFileAtomic } from './fsutil';
import type { JournalData, OpEntry } from './types';

const MAX_ENTRIES = 300;

function emptyJournal(): JournalData {
  return { version: 1, seq: 0, undo: [], redo: [], pending: null, pendingDirection: null };
}

export class Journal {
  readonly file: string;
  data: JournalData;

  constructor(rootDir: string) {
    this.file = path.join(rootDir, LOCAL_DIR, 'journal.json');
    this.data = this.read();
  }

  private read(): JournalData {
    const text = readText(this.file);
    if (text === null) return emptyJournal();
    try {
      const v = JSON.parse(text) as JournalData;
      if (v && v.version === 1 && Array.isArray(v.undo) && Array.isArray(v.redo)) {
        return { ...emptyJournal(), ...v };
      }
    } catch {
      // 本机记录损坏不应阻止打开知识库
    }
    return emptyJournal();
  }

  private save(): void {
    writeFileAtomic(this.file, JSON.stringify(this.data));
  }

  nextSeq(): number {
    this.data.seq += 1;
    return this.data.seq;
  }

  /** 先记下意图，再去改磁盘。 */
  setPending(entry: OpEntry, direction: 'forward' | 'backward'): void {
    this.data.pending = entry;
    this.data.pendingDirection = direction;
    this.save();
  }

  clearPending(): void {
    this.data.pending = null;
    this.data.pendingDirection = null;
    this.save();
  }

  /** 一笔新操作完成：进撤销栈，清空重做栈。 */
  push(entry: OpEntry): void {
    this.data.pending = null;
    this.data.pendingDirection = null;
    this.data.undo.push(entry);
    this.data.redo = [];
    if (this.data.undo.length > MAX_ENTRIES) this.data.undo.splice(0, this.data.undo.length - MAX_ENTRIES);
    this.save();
  }

  /** 系统动作完成：不动撤销历史。 */
  finishSystem(): void {
    this.data.pending = null;
    this.data.pendingDirection = null;
    this.save();
  }

  peekUndo(): OpEntry | null {
    return this.data.undo.length ? this.data.undo[this.data.undo.length - 1] : null;
  }

  peekRedo(): OpEntry | null {
    return this.data.redo.length ? this.data.redo[this.data.redo.length - 1] : null;
  }

  /** 把栈顶移到另一侧。调用前磁盘已按目标方向写好。 */
  moveTop(from: 'undo' | 'redo', entry: OpEntry): void {
    const src = this.data[from];
    const dst = this.data[from === 'undo' ? 'redo' : 'undo'];
    if (src.length && src[src.length - 1] === entry) src.pop();
    dst.push(entry);
    this.data.pending = null;
    this.data.pendingDirection = null;
    this.save();
  }

  /** 丢弃一条记录（已确认失效，或执行失败后放回）。 */
  drop(entry: OpEntry): void {
    this.data.undo = this.data.undo.filter((e) => e !== entry);
    this.data.redo = this.data.redo.filter((e) => e !== entry);
    this.save();
  }

  /** 标记依赖已清除内容的旧记录为失效。 */
  invalidate(predicate: (entry: OpEntry) => string | null): number {
    let count = 0;
    for (const list of [this.data.undo, this.data.redo]) {
      for (const e of list) {
        if (e.invalid) continue;
        const reason = predicate(e);
        if (reason) {
          e.invalid = true;
          e.invalidReason = reason;
          count++;
        }
      }
    }
    if (count) this.save();
    return count;
  }

  clearHistory(): void {
    this.data.undo = [];
    this.data.redo = [];
    this.save();
  }
}
