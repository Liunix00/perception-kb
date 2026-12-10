
// 会话：把“规划 → 记日志 → 落盘 → 回填”串成一次可撤销的操作，
// 并负责撤销重做、崩溃恢复、文件监测和永久删除。

import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { watch, type FSWatcher } from 'chokidar';
import { CATALOG_FILE, Library, LOCAL_DIR, MAP_FILE, NODES_DIR, TOPICS_DIR, TRASH_DIR } from './library';
import { Journal } from './journal';
import {
  OpError,
  findReferences,
  planAddLink,
  planAddExternal,
  planAddNode,
  planAddReference,
  planAddResources,
  planConvertToFolder,
  planMove,
  planRegisterItem,
  planRelink,
  planRemoveItem,
  planRemoveLink,
  planRestore,
  planTrash,
  planUpdateItem,
  planUpdateNode,
  type AddNodeInput,
  type AddResourcesInput,
  type AddResourcesResult,
  type ItemPatch,
  type NodePatch,
  type Plan,
  type RegisterItemInput,
} from './plans';
import { newOpId } from './ids';
import {
  HEAVY_DIRS,
  copyFileNoOverwrite,
  exists,
  isDirectory,
  isTempName,
  listDirSafe,
  readText,
  removeDirIfEmpty,
  removeIfExists,
  statSafe,
  writeFileAtomic,
  writeJsonAtomic,
} from './fsutil';
import { fromPosix, isInside } from './paths';
import type {
  FileWrite,
  HistoryInfo,
  MoveTarget,
  NodeLink,
  OpEntry,
  ResourceKind,
  Snapshot,
} from './types';

export interface UndoResult {
  applied: boolean;
  label: string | null;
  skipped: number;
  message?: string;
  /** 撤销新建时因目录内已有资料而改为移入回收站。 */
  degraded?: boolean;
  nodeId?: string;
}

export interface PurgeRef {
  topicId: string;
  topicTitle: string;
  itemId: string;
  itemTitle: string;
  where: 'main' | 'free' | 'trash';
  trashId?: string;
}

export interface PurgePreview {
  trashId: string;
  branchTitle: string;
  topicCount: number;
  folderCount: number;
  nodes: { id: string; title: string; path: string[] }[];
  folders: string[];
  items: { topicId: string; topicTitle: string; id: string; title: string; kind: ResourceKind; path: string }[];
  references: { itemId: string; itemTitle: string; refs: PurgeRef[] }[];
  blocked: boolean;
}

export interface TreeEntry {
  name: string;
  type: 'file' | 'dir' | 'symlink';
  size: number;
  mtime: number;
  heavy: boolean;
}

class CrashSimulation extends Error {}

export class Session extends EventEmitter {
  lib: Library | null = null;
  journal: Journal | null = null;
  recoveryNote: string | null = null;
  /** 测试用：写完第 n 个 JSON 后模拟中断。 */
  faultAfterWrites: number | null = null;
  /** 测试用：中断时不回滚，模拟断电。 */
  crashMode = false;

  private watcher: FSWatcher | null = null;
  private debounce: NodeJS.Timeout | null = null;
  /** 永久删除期间不响应外部变更：避免在正在清除的目录里补写清单。 */
  private purging = false;

  get isOpen(): boolean {
    return this.lib !== null;
  }

  private requireLib(): Library {
    if (!this.lib) throw new OpError('尚未打开知识库');
    return this.lib;
  }

  // ---------- 打开、关闭 ----------

  create(dir: string, opts: { rootTitle?: string } = {}): Snapshot {
    Library.create(dir, opts);
    return this.open(dir);
  }

  open(dir: string): Snapshot {
    this.close();
    const lib = Library.open(dir);
    this.lib = lib;
    this.journal = new Journal(lib.rootDir);
    this.recoveryNote = this.recoverPending();
    lib.scanAll();
    this.startWatching();
    this.emitChanged('open');
    return this.snapshot();
  }

  close(): void {
    void this.stopWatching();
    this.lib = null;
    this.journal = null;
    this.recoveryNote = null;
  }

  snapshot(): Snapshot {
    return this.requireLib().snapshot(this.history());
  }

  history(): HistoryInfo {
    const j = this.journal;
    if (!j) return { canUndo: false, canRedo: false, undoLabel: null, redoLabel: null, undoCount: 0, redoCount: 0 };
    const u = [...j.data.undo].reverse().find((e) => !e.invalid) ?? null;
    const r = [...j.data.redo].reverse().find((e) => !e.invalid) ?? null;
    return {
      canUndo: !!u,
      canRedo: !!r,
      undoLabel: u?.label ?? null,
      redoLabel: r?.label ?? null,
      undoCount: j.data.undo.length,
      redoCount: j.data.redo.length,
    };
  }

  // ---------- 提交引擎 ----------

  /** 记下意图 → 落盘 → 标记完成 → 回填内存。失败时回滚已写入的部分。 */
  private commit(plan: Plan | null): unknown {
    if (!plan) return null;
    const lib = this.requireLib();
    const journal = this.journal as Journal;
    const entry: OpEntry = {
      id: newOpId(),
      type: plan.type,
      label: plan.label,
      at: new Date().toISOString(),
      writes: plan.writes,
      copies: plan.copies,
      created: plan.copies.map((c) => c.dest),
      createdDirs: plan.createdDirs,
      nodes: plan.nodes,
      meta: plan.system ? { ...(plan.meta ?? {}), system: true } : plan.meta,
    };
    journal.setPending(entry, 'forward');
    try {
      this.applyForward(entry);
    } catch (err) {
      if (err instanceof CrashSimulation) throw err;
      journal.clearPending();
      lib.reloadFromDisk();
      throw err;
    }
    if (plan.system) journal.finishSystem();
    else journal.push(entry);
    lib.applyWrites(entry.writes);
    lib.scanPaths([...entry.created, ...entry.createdDirs]);
    this.emitChanged(plan.type);
    return plan.result;
  }

  /**
   * 提交一份已经规划好的计划（命令行入口用）：与界面操作走同一套日志、落盘与回滚。
   * 调用方负责先确认库可写、没有待恢复事务。
   */
  commitPlan(plan: Plan): unknown {
    return this.commit(plan);
  }

  /**
   * 撤销指定的一条记录（命令行入口用）：调用方已确认它是当前可撤销的记录，
   * 且相关文件与值没有被后续改动。
   */
  undoEntry(entry: OpEntry): void {
    const lib = this.requireLib();
    const journal = this.journal as Journal;
    journal.setPending(entry, 'backward');
    try {
      this.applyBackward(entry);
    } catch (err) {
      journal.clearPending();
      lib.reloadFromDisk();
      throw err;
    }
    journal.moveTop('undo', entry);
    lib.applyWrites(entry.writes, 'backward');
    lib.scanPaths([...entry.created, ...entry.createdDirs]);
    this.emitChanged('undo');
  }

  private revertWrite(w: FileWrite): void {
    const abs = this.requireLib().abs(w.path);
    if (readText(abs) !== w.after) return;
    if (w.before === null) removeIfExists(abs);
    else writeFileAtomic(abs, w.before);
  }

  private applyForward(entry: OpEntry): void {
    const lib = this.requireLib();
    for (const w of entry.writes) {
      if (readText(lib.abs(w.path)) !== w.before) {
        throw new OpError('文件已被外部修改：' + w.path + '。请刷新后重试。');
      }
    }
    for (const d of entry.createdDirs) {
      if (exists(lib.abs(d))) throw new OpError('目标目录已存在：' + d);
    }
    for (const c of entry.copies) {
      if (!exists(c.src)) throw new OpError('原始文件已不存在，无法重做：' + c.src);
      if (exists(lib.abs(c.dest))) throw new OpError('目标文件已存在：' + c.dest);
    }
    const done: FileWrite[] = [];
    const madeDirs: string[] = [];
    const copied: string[] = [];
    try {
      for (const d of entry.createdDirs) {
        const abs = lib.abs(d);
        if (!exists(abs)) {
          fs.mkdirSync(abs, { recursive: true });
          madeDirs.push(abs);
        }
      }
      for (const c of entry.copies) {
        const abs = lib.abs(c.dest);
        copyFileNoOverwrite(c.src, abs);
        copied.push(abs);
      }
      let n = 0;
      for (const w of entry.writes) {
        if (this.faultAfterWrites !== null && n >= this.faultAfterWrites) {
          if (this.crashMode) throw new CrashSimulation('模拟断电');
          throw new Error('模拟写入失败');
        }
        const abs = lib.abs(w.path);
        if (w.after === null) removeIfExists(abs);
        else writeFileAtomic(abs, w.after);
        done.push(w);
        n++;
      }
    } catch (err) {
      if (err instanceof CrashSimulation) throw err;
      for (const w of [...done].reverse()) this.revertWrite(w);
      for (const f of [...copied].reverse()) removeIfExists(f);
      for (const d of [...madeDirs].reverse()) removeDirIfEmpty(d);
      throw err;
    }
  }

  private applyBackward(entry: OpEntry): void {
    const lib = this.requireLib();
    for (const w of entry.writes) {
      if (readText(lib.abs(w.path)) !== w.after) {
        throw new OpError('相关文件已被外部修改，无法撤销：' + w.path);
      }
    }
    const done: FileWrite[] = [];
    try {
      for (const w of [...entry.writes].reverse()) {
        const abs = lib.abs(w.path);
        if (w.before === null) removeIfExists(abs);
        else writeFileAtomic(abs, w.before);
        done.push(w);
      }
      for (const f of [...entry.created].reverse()) removeIfExists(lib.abs(f));
      for (const d of [...entry.createdDirs].sort((a, b) => b.split('/').length - a.split('/').length)) {
        removeDirIfEmpty(lib.abs(d));
      }
    } catch (err) {
      for (const w of [...done].reverse()) {
        const abs = lib.abs(w.path);
        if (readText(abs) !== w.before) continue;
        if (w.after === null) removeIfExists(abs);
        else writeFileAtomic(abs, w.after);
      }
      throw err;
    }
  }

  // ---------- 撤销与重做 ----------

  undo(): UndoResult {
    const lib = this.requireLib();
    const journal = this.journal as Journal;
    let skipped = 0;
    let entry = journal.peekUndo();
    while (entry && entry.invalid) {
      journal.drop(entry);
      entry = journal.peekUndo();
      skipped++;
    }
    if (!entry) {
      return {
        applied: false,
        label: null,
        skipped,
        message: skipped ? '已跳过 ' + skipped + ' 条失效记录，没有可撤销的操作' : '没有可撤销的操作',
      };
    }

    // 撤销“新建”时，目录里若已有后来加入的资料，保留真实文件，改为移入回收站。
    if (entry.type === 'createNode' || entry.type === 'convertToFolder') {
      const folder = typeof entry.meta?.folder === 'string' ? entry.meta.folder : null;
      const node = lib.nodes.get(entry.nodes[0]);
      if (folder && node && node.placement.kind !== 'trash' && isDirectory(lib.abs(folder)) && hasForeignFiles(lib.abs(folder))) {
        journal.drop(entry);
        this.commit(planTrash(lib, node.id));
        return {
          applied: true,
          label: entry.label,
          skipped,
          degraded: true,
          nodeId: node.id,
          message: '「' + node.title + '」中有后来加入的资料，已改为移入回收站，可在那里找到并打开文件。',
        };
      }
    }

    journal.setPending(entry, 'backward');
    try {
      this.applyBackward(entry);
    } catch (err) {
      journal.clearPending();
      lib.reloadFromDisk();
      return { applied: false, label: entry.label, skipped, message: (err as Error).message };
    }
    journal.moveTop('undo', entry);
    lib.applyWrites(entry.writes, 'backward');
    lib.scanPaths([...entry.created, ...entry.createdDirs]);
    this.emitChanged('undo');
    return { applied: true, label: entry.label, skipped, nodeId: entry.nodes[0] };
  }

  redo(): UndoResult {
    const lib = this.requireLib();
    const journal = this.journal as Journal;
    let skipped = 0;
    let entry = journal.peekRedo();
    while (entry && entry.invalid) {
      journal.drop(entry);
      entry = journal.peekRedo();
      skipped++;
    }
    if (!entry) {
      return {
        applied: false,
        label: null,
        skipped,
        message: skipped ? '已跳过 ' + skipped + ' 条失效记录，没有可重做的操作' : '没有可重做的操作',
      };
    }
    journal.setPending(entry, 'forward');
    try {
      this.applyForward(entry);
    } catch (err) {
      journal.clearPending();
      lib.reloadFromDisk();
      return { applied: false, label: entry.label, skipped, message: (err as Error).message };
    }
    journal.moveTop('redo', entry);
    lib.applyWrites(entry.writes);
    lib.scanPaths([...entry.created, ...entry.createdDirs]);
    this.emitChanged('redo');
    return { applied: true, label: entry.label, skipped, nodeId: entry.nodes[0] };
  }

  clearHistory(): void {
    (this.journal as Journal).clearHistory();
    this.emitChanged('history');
  }

  // ---------- 崩溃恢复 ----------

  /** 重开时处理上次未确认完成的操作：能补完就补完，否则回退，并给出可读的状态。 */
  private recoverPending(): string | null {
    const lib = this.requireLib();
    const journal = this.journal as Journal;
    const entry = journal.data.pending;
    const direction = journal.data.pendingDirection;
    if (!entry) return null;

    const state = (w: FileWrite): 'before' | 'after' | 'other' => {
      const cur = readText(lib.abs(w.path));
      if (cur === w.before) return 'before';
      if (cur === w.after) return 'after';
      return 'other';
    };

    if (direction === 'backward') {
      const conflicts = entry.writes.filter((w) => state(w) === 'other');
      if (conflicts.length) {
        entry.invalid = true;
        entry.invalidReason = '执行中断，且相关文件已被外部修改';
        journal.clearPending();
        return '上次撤销中断，且相关文件已被外部修改，已把该记录标为失效：' + entry.label;
      }
      for (const w of [...entry.writes].reverse()) {
        if (state(w) === 'after') {
          if (w.before === null) removeIfExists(lib.abs(w.path));
          else writeFileAtomic(lib.abs(w.path), w.before);
        }
      }
      for (const f of [...entry.created].reverse()) removeIfExists(lib.abs(f));
      for (const d of [...entry.createdDirs].sort((a, b) => b.split('/').length - a.split('/').length)) {
        removeDirIfEmpty(lib.abs(d));
      }
      if (journal.data.undo.includes(entry)) journal.moveTop('undo', entry);
      else if (journal.data.redo.includes(entry)) journal.moveTop('redo', entry);
      else journal.clearPending();
      return '已补完上次中断的撤销：' + entry.label;
    }

    const conflicts = entry.writes.filter((w) => state(w) === 'other');
    if (!conflicts.length) {
      try {
        for (const d of entry.createdDirs) {
          if (!exists(lib.abs(d))) fs.mkdirSync(lib.abs(d), { recursive: true });
        }
        for (const c of entry.copies) {
          const dest = lib.abs(c.dest);
          const st = statSafe(dest);
          const src = statSafe(c.src);
          if (src && (!st || st.size !== src.size)) fs.copyFileSync(c.src, dest);
        }
        for (const w of entry.writes) {
          if (state(w) === 'after') continue;
          if (w.after === null) removeIfExists(lib.abs(w.path));
          else writeFileAtomic(lib.abs(w.path), w.after);
        }
        if (entry.meta?.system) journal.finishSystem();
        else journal.push(entry);
        return '已补完上次中断的保存：' + entry.label;
      } catch {
        // 补完失败，转入回退
      }
    }
    for (const w of [...entry.writes].reverse()) {
      if (state(w) === 'after') {
        if (w.before === null) removeIfExists(lib.abs(w.path));
        else writeFileAtomic(lib.abs(w.path), w.before);
      }
    }
    for (const f of [...entry.created].reverse()) removeIfExists(lib.abs(f));
    for (const d of [...entry.createdDirs].sort((a, b) => b.split('/').length - a.split('/').length)) {
      removeDirIfEmpty(lib.abs(d));
    }
    journal.clearPending();
    return conflicts.length
      ? '上次中断的保存已回退（' + entry.label + '）：相关文件已被外部修改。'
      : '上次中断的保存已回退：' + entry.label;
  }

  // ---------- 主题操作 ----------

  addNode(input: AddNodeInput): unknown {
    return this.commit(planAddNode(this.requireLib(), input));
  }

  updateNode(id: string, patch: NodePatch): unknown {
    return this.commit(planUpdateNode(this.requireLib(), id, patch));
  }

  convertToFolder(id: string): unknown {
    return this.commit(planConvertToFolder(this.requireLib(), id));
  }

  move(id: string, target: MoveTarget): unknown {
    return this.commit(planMove(this.requireLib(), id, target));
  }

  trash(id: string): unknown {
    return this.commit(planTrash(this.requireLib(), id));
  }

  restore(trashId: string, target: MoveTarget): unknown {
    return this.commit(planRestore(this.requireLib(), trashId, target));
  }

  addLink(id: string, link: NodeLink): unknown {
    return this.commit(planAddLink(this.requireLib(), id, link));
  }

  removeLink(id: string, index: number): unknown {
    return this.commit(planRemoveLink(this.requireLib(), id, index));
  }

  // ---------- 资料操作 ----------

  addResources(topicId: string, input: AddResourcesInput): AddResourcesResult {
    const { plan, result } = planAddResources(this.requireLib(), topicId, input);
    if (plan) this.commit(plan);
    return result;
  }

  updateItem(topicId: string, itemId: string, patch: ItemPatch): unknown {
    return this.commit(planUpdateItem(this.requireLib(), topicId, itemId, patch));
  }

  removeItem(topicId: string, itemId: string): unknown {
    return this.commit(planRemoveItem(this.requireLib(), topicId, itemId));
  }

  /** 确认登记：把主题目录里的一条未登记条目写进清单，必须带人工摘要。 */
  registerItem(topicId: string, input: RegisterItemInput): unknown {
    return this.commit(planRegisterItem(this.requireLib(), topicId, input));
  }

  addReference(topicId: string, targetItemId: string): unknown {
    return this.commit(planAddReference(this.requireLib(), topicId, targetItemId));
  }

  addExternal(topicId: string, input: { path: string; title?: string }): unknown {
    return this.commit(planAddExternal(this.requireLib(), topicId, input));
  }

  relink(topicId: string, itemId: string, candidateRel: string): unknown {
    return this.commit(planRelink(this.requireLib(), topicId, itemId, candidateRel));
  }

  candidates(topicId: string, itemId: string): string[] {
    const lib = this.requireLib();
    const list = lib.findCandidates(topicId, itemId);
    const st = lib.itemStatus.get(itemId);
    if (st) st.candidates = list;
    return list;
  }

  /** 手动刷新：重新读取磁盘并登记新文件。 */
  refresh(): void {
    this.onExternalChange(true);
  }

  /** 展开项目或目录时，按需列出其中一层。 */
  listTree(topicId: string, itemId: string, subPath = ''): { entries: TreeEntry[]; truncated: boolean } {
    const lib = this.requireLib();
    const loc = lib.itemIndex.get(itemId);
    const dir = lib.topicDir(topicId);
    if (!loc || loc.topicId !== topicId) throw new OpError('资料条目不存在');
    if (loc.item.kind !== 'project' && loc.item.kind !== 'folder') throw new OpError('该条目不是目录');
    if (!dir) throw new OpError('主题目录不存在');
    const base = path.resolve(dir, fromPosix(loc.item.path));
    const target = path.resolve(base, fromPosix(subPath));
    if (!isInside(base, target)) throw new OpError('路径越出主题目录');
    const entries: TreeEntry[] = [];
    let truncated = false;
    for (const e of listDirSafe(target)) {
      if (isTempName(e.name) || e.name === '.DS_Store' || e.name === 'Thumbs.db' || e.name === 'desktop.ini') continue;
      if (entries.length >= 1000) {
        truncated = true;
        break;
      }
      const st = statSafe(path.join(target, e.name));
      const type: TreeEntry['type'] = e.isSymbolicLink() ? 'symlink' : e.isDirectory() ? 'dir' : 'file';
      entries.push({
        name: e.name,
        type,
        size: st ? st.size : 0,
        mtime: st ? st.mtimeMs : 0,
        heavy: type === 'dir' && HEAVY_DIRS.has(e.name),
      });
    }
    entries.sort((a, b) => {
      if ((a.type === 'dir') !== (b.type === 'dir')) return a.type === 'dir' ? -1 : 1;
      return a.name.localeCompare(b.name, 'zh-Hans-CN');
    });
    return { entries, truncated };
  }

  // ---------- 永久删除 ----------

  purgePreview(trashId: string): PurgePreview {
    const lib = this.requireLib();
    const m = lib.trash.get(trashId);
    if (!m) throw new OpError('回收块不存在');
    const rootNode = lib.nodes.get(m.branchRootId);
    if (!rootNode) throw new OpError('回收块指向的分支根不存在');
    const ids = lib.subtree(rootNode.id);
    const idSet = new Set(ids);
    const nodes = ids.map((id) => ({ id, title: lib.nodes.get(id)?.title ?? id, path: lib.titleChain(id) }));
    const folders = ids
      .map((id) => lib.nodes.get(id))
      .filter((n) => n && n.storageType === 'folder' && n.folder)
      .map((n) => n?.folder as string);
    const items: PurgePreview['items'] = [];
    for (const id of ids) {
      const cat = lib.catalogs.get(id);
      if (!cat) continue;
      for (const it of cat.items) {
        items.push({ topicId: id, topicTitle: lib.nodes.get(id)?.title ?? id, id: it.id, title: it.title, kind: it.kind, path: it.path });
      }
    }
    const references: PurgePreview['references'] = [];
    for (const it of items) {
      if (it.kind === 'reference' || it.kind === 'external') continue;
      const refs: PurgeRef[] = findReferences(lib, it.id, idSet).map((r) => {
        const branch = lib.branchRootOf(r.topicId);
        const bp = branch ? lib.nodes.get(branch)?.placement : undefined;
        return {
          topicId: r.topicId,
          topicTitle: lib.nodes.get(r.topicId)?.title ?? r.topicId,
          itemId: r.item.id,
          itemTitle: r.item.title,
          where: bp && bp.kind === 'trash' ? 'trash' : bp && bp.kind === 'free' ? 'free' : 'main',
          trashId: bp && bp.kind === 'trash' ? bp.trashId : undefined,
        };
      });
      if (refs.length) references.push({ itemId: it.id, itemTitle: it.title, refs });
    }
    return {
      trashId,
      branchTitle: rootNode.title,
      topicCount: ids.length,
      folderCount: folders.length,
      nodes,
      folders,
      items,
      references,
      blocked: references.length > 0,
    };
  }

  /** 永久删除一个回收块。不可撤销；依赖已清除内容的旧撤销记录同时失效。 */
  async purge(trashId: string): Promise<{ removedNodes: number; removedFolders: number }> {
    const lib = this.requireLib();
    const journal = this.journal as Journal;
    const preview = this.purgePreview(trashId);
    if (preview.blocked) throw new OpError('仍有资料被其他主题引用，请先转交资料归属或解除引用');

    // 目录正被监测器占用时删不掉：先停掉监测并等句柄释放，清除完再恢复。
    await this.stopWatching();
    const failed: string[] = [];
    this.purging = true;
    try {
      for (const folder of preview.folders) {
        if (!folder.startsWith(TOPICS_DIR + '/')) continue;
        const abs = lib.abs(folder);
        if (!exists(abs)) continue;
        try {
          // Windows 上刚被别的进程打开过的文件会进入“删除挂起”，目录项要等句柄释放才消失，
          // 这时删目录会报 ENOTEMPTY 或 EPERM。重试几次，等句柄释放后再删。
          fs.rmSync(abs, { recursive: true, force: true, maxRetries: 10, retryDelay: 120 });
        } catch (err) {
          failed.push(folder + '（' + (err as Error).message + '）');
        }
      }
    } finally {
      this.purging = false;
      if (this.lib) this.startWatching();
    }
    if (failed.length) {
      lib.reloadFromDisk();
      throw new OpError('以下目录无法清除，回收块已保留：' + failed.join('；'));
    }

    const purgedNodes = new Set(preview.nodes.map((n) => n.id));
    const purgedPaths = new Set<string>([
      ...preview.nodes.map((n) => lib.nodePath(n.id)),
      ...preview.folders,
      lib.manifestPath(trashId),
    ]);
    const nodeFiles = new Set<string>();
    for (const id of purgedNodes) {
      const rel = lib.nodePath(id);
      nodeFiles.add(rel);
      removeIfExists(lib.abs(rel));
    }
    const manifestRel = lib.manifestPath(trashId);
    removeIfExists(lib.abs(manifestRel));
    removeDirIfEmpty(lib.abs(path.posix.dirname(manifestRel)));

    // 其他主题指向已清除节点或资料的关联一并去掉
    for (const n of lib.nodes.values()) {
      if (purgedNodes.has(n.id)) continue;
      const kept = n.links.filter((l) => !purgedNodes.has(l.targetNodeId) && !(l.sourceResourceId && !lib.itemIndex.has(l.sourceResourceId)));
      if (kept.length !== n.links.length) {
        const copy = { ...n, links: kept };
        writeFileAtomic(lib.abs(lib.nodePath(n.id)), lib.nodeText(copy));
      }
    }

    lib.load();
    lib.scanAll();
    journal.invalidate((entry) => {
      const touches = (p: string) => {
        for (const q of purgedPaths) {
          if (p === q || p.startsWith(q + '/')) return true;
        }
        return false;
      };
      if (entry.nodes.some((id) => purgedNodes.has(id))) return '涉及的节点已被永久删除';
      if (entry.writes.some((w) => touches(w.path))) return '涉及的文件已被永久删除';
      if (entry.copies.some((c) => touches(c.dest))) return '涉及的文件已被永久删除';
      return null;
    });
    this.emitChanged('purge');
    return { removedNodes: preview.topicCount, removedFolders: preview.folderCount };
  }

  // ---------- 修复动作 ----------

  resolveFolder(nodeId: string, relDir: string): void {
    this.requireLib().resolveFolder(nodeId, relDir);
    this.afterRepair();
  }

  createMissingFolder(nodeId: string): void {
    this.requireLib().createMissingFolder(nodeId);
    this.afterRepair();
  }

  repairTrashManifest(nodeId: string): void {
    this.requireLib().repairTrashManifest(nodeId);
    this.afterRepair();
  }

  private afterRepair(): void {
    this.requireLib().scanAll();
    this.emitChanged('repair');
  }

  /** 是否允许在文件管理器中显示或用系统程序打开：库内路径（不含 .local/）或已登记的库外资源。 */
  isAllowedPath(abs: string): boolean {
    const lib = this.lib;
    if (!lib) return false;
    const p = path.resolve(abs);
    if (isInside(lib.rootDir, p) && !isInside(path.join(lib.rootDir, LOCAL_DIR), p)) return true;
    for (const cat of lib.catalogs.values()) {
      for (const it of cat.items) {
        if (it.kind === 'external' && !/^https?:\/\//i.test(it.path) && path.resolve(it.path) === p) return true;
      }
    }
    return false;
  }

  // ---------- 本机视图状态 ----------

  loadView(): unknown {
    const lib = this.lib;
    if (!lib) return null;
    const text = readText(path.join(lib.rootDir, LOCAL_DIR, 'view.json'));
    if (text === null) return null;
    try {
      return JSON.parse(text);
    } catch {
      return null;
    }
  }

  saveView(view: unknown): void {
    const lib = this.lib;
    if (!lib) return;
    writeJsonAtomic(path.join(lib.rootDir, LOCAL_DIR, 'view.json'), view);
  }

  // ---------- 文件监测 ----------

  /** 停掉文件监测并等句柄释放：目录被监测器占用时删不掉。 */
  private async stopWatching(): Promise<void> {
    if (this.debounce) {
      clearTimeout(this.debounce);
      this.debounce = null;
    }
    const watcher = this.watcher;
    this.watcher = null;
    if (watcher) await watcher.close();
  }

  private startWatching(): void {
    const lib = this.requireLib();
    const root = lib.rootDir;
    const ignored = (p: string) => {
      const rel = path.relative(root, p);
      if (!rel || rel.startsWith('..')) return false;
      return rel.split(path.sep)[0] === LOCAL_DIR || isTempName(path.basename(p));
    };
    this.watcher = watch(
      [path.join(root, MAP_FILE), path.join(root, NODES_DIR), path.join(root, TRASH_DIR), path.join(root, TOPICS_DIR)],
      {
        ignoreInitial: true,
        // 只看主题目录这一层：只认条目名称，文件夹内部的变化不监控。
        depth: 1,
        ignored,
        awaitWriteFinish: { stabilityThreshold: 500, pollInterval: 100 },
      },
    );
    this.watcher.on('all', () => this.scheduleReload());
    // 监测器初始化期间新增的文件会被当成初始内容忽略，就绪后补一次核对。
    this.watcher.on('ready', () => this.scheduleReload());
    this.watcher.on('error', () => {
      /* 监测失败时仍可手动刷新 */
    });
  }

  private scheduleReload(): void {
    if (this.purging) return;
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = setTimeout(() => {
      this.debounce = null;
      this.onExternalChange(false);
    }, 400);
  }

  private onExternalChange(force: boolean): void {
    const lib = this.lib;
    if (!lib || this.purging) return;
    try {
      // 扫描只读：重新读取磁盘并刷新“未登记”清单，不写任何文件。
      const changed = lib.reloadFromDisk();
      if (changed || force) this.emitChanged('external');
    } catch (err) {
      this.emit('error', err);
    }
  }

  private emitChanged(reason: string): void {
    this.emit('changed', { reason });
  }

}

/** 主题目录里除清单和临时文件之外是否还有内容。 */
function hasForeignFiles(dirAbs: string): boolean {
  return listDirSafe(dirAbs).some(
    (e) => e.name !== CATALOG_FILE && !isTempName(e.name) && e.name !== '.DS_Store' && e.name !== 'Thumbs.db',
  );
}
