
// 操作规划：每个用户动作先生成一份“计划”（要写哪些 JSON、复制哪些文件），
// 由 Session 记入本机日志后一次落盘。规划阶段只读，不改磁盘。

import path from 'node:path';
import {
  FORMAT_VERSION,
  LINK_TYPES,
  type CatalogDoc,
  type FileCopy,
  type FileWrite,
  type MoveTarget,
  type NodeLink,
  type NodeRecord,
  type ProjectRoles,
  type ResourceItem,
  type ResourceKind,
  type ResourceSource,
  type TrashManifest,
} from './types';
import { CATALOG_FILE, Library, TOPICS_DIR, cloneCatalog, cloneItem, cloneNode } from './library';
import { newNodeId, newResourceId, newTrashId } from './ids';
import { nextBranchColor } from './colors';
import { folderNameFor, fromPosix, isInside, stripExtension, toPosix } from './paths';
import { HEAVY_DIRS, exists, isDirectory, isIgnoredName, listDirSafe, looksLikeProject, statSafe, uniqueDestName } from './fsutil';
import { OpError } from './errors';

export { OpError };

export interface Plan {
  type: string;
  label: string;
  writes: FileWrite[];
  copies: FileCopy[];
  /** 复制产生的目录（相对库根），撤销时在清空后删除。 */
  createdDirs: string[];
  nodes: string[];
  /** 系统动作（自动登记等），不进撤销历史。 */
  system?: boolean;
  result?: unknown;
  meta?: Record<string, unknown>;
}

export class PlanBuilder {
  private writes = new Map<string, FileWrite>();
  private copies: FileCopy[] = [];
  private dirs: string[] = [];
  private nodeIds = new Set<string>();

  constructor(readonly lib: Library) {}

  private put(rel: string, after: string | null): void {
    const cur = this.writes.get(rel);
    if (cur) cur.after = after;
    else this.writes.set(rel, { path: rel, before: this.lib.rawText(rel), after });
  }

  saveNode(node: NodeRecord): void {
    this.nodeIds.add(node.id);
    this.put(this.lib.nodePath(node.id), this.lib.nodeText(node));
  }

  removeNode(id: string): void {
    this.nodeIds.add(id);
    this.put(this.lib.nodePath(id), null);
  }

  /** 新建主题尚未进入内存模型时，用 folder 给出它的目录。 */
  saveCatalog(topicId: string, cat: CatalogDoc, folder?: string | null): void {
    const rel = folder ? folder + '/' + CATALOG_FILE : this.lib.catalogPath(topicId);
    if (!rel) throw new OpError('该主题没有资料目录');
    this.nodeIds.add(topicId);
    this.put(rel, this.lib.catalogText(topicId, cat));
  }

  saveManifest(m: TrashManifest): void {
    this.put(this.lib.manifestPath(m.id), this.lib.manifestText(m));
  }

  removeManifest(trashId: string): void {
    this.put(this.lib.manifestPath(trashId), null);
  }

  copy(src: string, dest: string): void {
    this.copies.push({ src, dest });
  }

  createdDir(rel: string): void {
    this.dirs.push(rel);
  }

  get touchedNodes(): string[] {
    return [...this.nodeIds];
  }

  /** 没有任何实际变化时返回 null。 */
  build(type: string, label: string, result?: unknown, extra: { system?: boolean; meta?: Record<string, unknown> } = {}): Plan | null {
    const writes = [...this.writes.values()].filter((w) => w.before !== w.after);
    if (!writes.length && !this.copies.length) return null;
    return {
      type,
      label,
      writes,
      copies: this.copies,
      createdDirs: this.dirs,
      nodes: this.touchedNodes,
      system: extra.system,
      result,
      meta: extra.meta,
    };
  }
}

export function nowIso(): string {
  const d = new Date();
  const tz = -d.getTimezoneOffset();
  const sign = tz >= 0 ? '+' : '-';
  const abs = Math.abs(tz);
  const local = new Date(d.getTime() + tz * 60000);
  return (
    local.toISOString().slice(0, 19) +
    sign +
    String(Math.floor(abs / 60)).padStart(2, '0') +
    ':' +
    String(abs % 60).padStart(2, '0')
  );
}

function orderOf(lib: Library, id: string): number {
  const p = lib.nodes.get(id)?.placement;
  return p && p.kind === 'child' ? p.order : 0;
}

/**
 * 把 moving 放进 parentId 的子节点序列第 index 位。
 * 优先取相邻两项的中点，只在间隙不够时重排同级，尽量少改文件。
 */
function placeAmongSiblings(lib: Library, parentId: string, moving: NodeRecord, index: number, b: PlanBuilder): void {
  const siblings = lib.childrenOf(parentId).filter((id) => id !== moving.id);
  const seq = [...siblings];
  const at = Math.max(0, Math.min(index, seq.length));
  seq.splice(at, 0, moving.id);

  const prev = at > 0 ? orderOf(lib, seq[at - 1]) : null;
  const next = at < seq.length - 1 ? orderOf(lib, seq[at + 1]) : null;
  let newOrder: number | null = null;
  if (prev !== null && next !== null) {
    if (next - prev >= 2) newOrder = prev + Math.floor((next - prev) / 2);
  } else if (prev !== null) {
    newOrder = prev + 10;
  } else if (next !== null && next > 10) {
    newOrder = next - 10;
  }

  if (newOrder === null) {
    seq.forEach((id, i) => {
      const order = (i + 1) * 10;
      if (id === moving.id) {
        moving.placement = { kind: 'child', parentId, order };
      } else if (orderOf(lib, id) !== order) {
        const n = cloneNode(lib.nodes.get(id) as NodeRecord);
        n.placement = { kind: 'child', parentId, order };
        b.saveNode(n);
      }
    });
  } else {
    moving.placement = { kind: 'child', parentId, order: newOrder };
  }
  b.saveNode(moving);
}

// ---------- 主题 ----------

export interface AddNodeInput {
  parentId: string;
  /** 插在这个同级之后；省略则放在最后。 */
  afterId?: string | null;
  title: string;
  storageType: 'folder' | 'text';
  kind?: string;
  id?: string;
}

/** 主题成为总根的直接子主题时该用的分支色。 */
function branchColorFor(lib: Library, nodeId: string): number {
  return nextBranchColor(
    lib.childrenOf(lib.map.rootNodeId),
    (id) => lib.nodes.get(id)?.branchColor,
    nodeId,
  );
}

export function planAddNode(lib: Library, input: AddNodeInput): Plan {
  const parent = lib.nodes.get(input.parentId);
  if (!parent) throw new OpError('上级主题不存在');
  if (parent.placement.kind === 'trash') throw new OpError('不能在回收站中的主题下新增');
  lib.assertWritable([parent.id]);
  const id = input.id ?? newNodeId(new Set(lib.nodes.keys()));
  if (lib.nodes.has(id)) throw new OpError('节点 ID 已存在：' + id);
  const title = input.title.trim() || '未命名主题';
  const node: NodeRecord = {
    id,
    title,
    aliases: [],
    storageType: input.storageType,
    kind: input.kind ?? '',
    placement: { kind: 'child', parentId: parent.id, order: 0 },
    folder: null,
    note: '',
    links: [],
  };
  if (parent.placement.kind === 'root') node.branchColor = branchColorFor(lib, id);
  const b = new PlanBuilder(lib);
  const siblings = lib.childrenOf(parent.id);
  let index = siblings.length;
  if (input.afterId) {
    const i = siblings.indexOf(input.afterId);
    if (i >= 0) index = i + 1;
  }
  placeAmongSiblings(lib, parent.id, node, index, b);
  if (input.storageType === 'folder') {
    const folder = TOPICS_DIR + '/' + folderNameFor(id, title);
    if (exists(lib.abs(folder))) throw new OpError('已存在同 ID 的目录：' + folder + '，请先在“库体检”中处理');
    node.folder = folder;
    b.saveNode(node);
    b.saveCatalog(id, { formatVersion: FORMAT_VERSION, topicId: id, items: [] }, folder);
    b.createdDir(folder);
  }
  return b.build('createNode', '新建主题「' + title + '」', { node }, { meta: { folder: node.folder } }) as Plan;
}

function resolveTarget(lib: Library, movingId: string, target: MoveTarget): { parentId: string; index: number } | 'free' {
  if (target.kind === 'free') return 'free';
  if (target.kind === 'child') {
    return { parentId: target.parentId, index: lib.childrenOf(target.parentId).filter((id) => id !== movingId).length };
  }
  const sib = lib.nodes.get(target.siblingId);
  if (!sib) throw new OpError('参照的同级主题不存在');
  if (sib.placement.kind !== 'child') throw new OpError('总根和自由分支不能作为同级参照');
  const parentId = sib.placement.parentId;
  const siblings = lib.childrenOf(parentId).filter((id) => id !== movingId);
  const i = siblings.indexOf(sib.id);
  if (i < 0) throw new OpError('参照的同级主题不在同一上级下');
  return { parentId, index: target.kind === 'before' ? i : i + 1 };
}

function assertTargetParent(lib: Library, movingId: string, parentId: string): void {
  const parent = lib.nodes.get(parentId);
  if (!parent) throw new OpError('目标上级不存在');
  if (parent.placement.kind === 'trash') throw new OpError('不能挂到回收站中的主题下');
  if (lib.isDescendant(parentId, movingId)) throw new OpError('不能把主题移到它自己的下级');
  lib.assertWritable([movingId, parentId]);
}

export function planMove(lib: Library, id: string, target: MoveTarget): Plan | null {
  const node = lib.nodes.get(id);
  if (!node) throw new OpError('主题不存在');
  if (node.placement.kind === 'root') throw new OpError('总根不能移动');
  if (node.placement.kind === 'trash') throw new OpError('该主题在回收站中，请从回收站拖出');
  const resolved = resolveTarget(lib, id, target);
  if (resolved === 'free') {
    lib.assertWritable([id]);
    const t = target as { kind: 'free'; x: number; y: number };
    if (!Number.isFinite(t.x) || !Number.isFinite(t.y)) throw new OpError('无效的画布坐标');
    const b = new PlanBuilder(lib);
    const moved = cloneNode(node);
    moved.placement = { kind: 'free', x: Math.round(t.x), y: Math.round(t.y) };
    b.saveNode(moved);
    return b.build('move', '把「' + node.title + '」放到画布', { nodeId: id });
  }
  assertTargetParent(lib, id, resolved.parentId);
  const b = new PlanBuilder(lib);
  const moved = cloneNode(node);
  const wasRootChild = node.placement.kind === 'child' && node.placement.parentId === lib.map.rootNodeId;
  if (resolved.parentId === lib.map.rootNodeId && !wasRootChild) moved.branchColor = branchColorFor(lib, id);
  placeAmongSiblings(lib, resolved.parentId, moved, resolved.index, b);
  return b.build('move', '移动「' + node.title + '」', { nodeId: id });
}

export function planTrash(lib: Library, id: string): Plan {
  const node = lib.nodes.get(id);
  if (!node) throw new OpError('主题不存在');
  if (node.placement.kind === 'root') throw new OpError('总根受保护，不能删除');
  if (node.placement.kind === 'trash') throw new OpError('该主题已在回收站中');
  lib.assertWritable([id]);
  const trashId = newTrashId(new Set(lib.trash.keys()));
  const b = new PlanBuilder(lib);
  const moved = cloneNode(node);
  moved.placement = { kind: 'trash', trashId };
  b.saveNode(moved);
  b.saveManifest({
    id: trashId,
    branchRootId: id,
    previousPlacement: { ...node.placement },
    originalPath: lib.originalPathOf(id),
    removedAt: nowIso(),
  });
  const ids = lib.subtree(id);
  const folderCount = ids.filter((n) => lib.nodes.get(n)?.storageType === 'folder').length;
  return b.build('trash', '移入回收站「' + node.title + '」', {
    trashId,
    nodeId: id,
    topicCount: ids.length,
    folderCount,
  }) as Plan;
}

export function planRestore(lib: Library, trashId: string, target: MoveTarget): Plan {
  const m = lib.trash.get(trashId);
  if (!m) throw new OpError('回收块不存在');
  const node = lib.nodes.get(m.branchRootId);
  if (!node) throw new OpError('回收块指向的分支根不存在');
  if (node.placement.kind !== 'trash' || node.placement.trashId !== trashId) throw new OpError('回收清单与分支根不对应');
  const resolved = resolveTarget(lib, node.id, target);
  const b = new PlanBuilder(lib);
  const moved = cloneNode(node);
  if (resolved === 'free') {
    lib.assertWritable([node.id]);
    const t = target as { kind: 'free'; x: number; y: number };
    if (!Number.isFinite(t.x) || !Number.isFinite(t.y)) throw new OpError('无效的画布坐标');
    moved.placement = { kind: 'free', x: Math.round(t.x), y: Math.round(t.y) };
    b.saveNode(moved);
  } else {
    assertTargetParent(lib, node.id, resolved.parentId);
    if (resolved.parentId === lib.map.rootNodeId) moved.branchColor = branchColorFor(lib, node.id);
    placeAmongSiblings(lib, resolved.parentId, moved, resolved.index, b);
  }
  b.removeManifest(trashId);
  return b.build('restore', '从回收站取回「' + node.title + '」', { nodeId: node.id, trashId }) as Plan;
}

export interface NodePatch {
  title?: string;
  aliases?: string[];
  kind?: string;
  note?: string;
}

export function planUpdateNode(lib: Library, id: string, patch: NodePatch): Plan | null {
  const node = lib.nodes.get(id);
  if (!node) throw new OpError('主题不存在');
  lib.assertWritable([id]);
  const next = cloneNode(node);
  if (patch.title !== undefined) {
    const t = patch.title.trim();
    if (!t) throw new OpError('标题不能为空');
    next.title = t;
  }
  if (patch.aliases !== undefined) {
    next.aliases = [...new Set(patch.aliases.map((a) => a.trim()).filter(Boolean))];
  }
  if (patch.kind !== undefined) next.kind = patch.kind.trim();
  if (patch.note !== undefined) next.note = patch.note;
  const b = new PlanBuilder(lib);
  b.saveNode(next);
  const renamed = next.title !== node.title;
  const label = renamed ? '重命名「' + node.title + '」为「' + next.title + '」' : '修改「' + next.title + '」';
  return b.build('updateNode', label, { nodeId: id });
}

/** 为纯文字主题建立资料目录，沿用原 ID 和已有关系。 */
export function planConvertToFolder(lib: Library, id: string): Plan {
  const node = lib.nodes.get(id);
  if (!node) throw new OpError('主题不存在');
  if (node.storageType === 'folder') throw new OpError('已经是资料主题');
  lib.assertWritable([id]);
  const folder = TOPICS_DIR + '/' + folderNameFor(id, node.title);
  if (exists(lib.abs(folder))) throw new OpError('已存在同 ID 的目录：' + folder + '，请先在“库体检”中处理');
  const next = cloneNode(node);
  next.storageType = 'folder';
  next.folder = folder;
  const b = new PlanBuilder(lib);
  b.saveNode(next);
  b.saveCatalog(id, { formatVersion: FORMAT_VERSION, topicId: id, items: [] }, folder);
  b.createdDir(folder);
  return b.build('convertToFolder', '为「' + node.title + '」建立资料目录', { nodeId: id, folder }, { meta: { folder } }) as Plan;
}

export function planAddLink(lib: Library, id: string, link: NodeLink): Plan {
  const node = lib.nodes.get(id);
  if (!node) throw new OpError('主题不存在');
  if (!LINK_TYPES.includes(link.type)) throw new OpError('未知的关系类型');
  if (!lib.nodes.has(link.targetNodeId)) throw new OpError('目标主题不存在');
  if (link.targetNodeId === id) throw new OpError('不能关联到自己');
  if (link.sourceResourceId && !lib.itemIndex.has(link.sourceResourceId)) throw new OpError('依据的资料不存在');
  if (node.links.some((l) => l.type === link.type && l.targetNodeId === link.targetNodeId)) throw new OpError('已有相同的关系');
  lib.assertWritable([id]);
  const next = cloneNode(node);
  next.links.push({
    type: link.type,
    targetNodeId: link.targetNodeId,
    sourceResourceId: link.sourceResourceId || null,
    locator: link.locator?.trim() || null,
    note: link.note?.trim() || null,
  });
  const b = new PlanBuilder(lib);
  b.saveNode(next);
  return b.build('addLink', '为「' + node.title + '」添加关联', { nodeId: id }) as Plan;
}

export function planRemoveLink(lib: Library, id: string, index: number): Plan | null {
  const node = lib.nodes.get(id);
  if (!node) throw new OpError('主题不存在');
  if (index < 0 || index >= node.links.length) throw new OpError('关联不存在');
  lib.assertWritable([id]);
  const next = cloneNode(node);
  next.links.splice(index, 1);
  const b = new PlanBuilder(lib);
  b.saveNode(next);
  return b.build('removeLink', '移除「' + node.title + '」的一条关联', { nodeId: id });
}

// ---------- 资料清单 ----------

export interface CopyPlan {
  copies: FileCopy[];
  dirs: string[];
  skippedHeavy: string[];
  skippedLinks: number;
}

const MAX_PROJECT_FILES = 20000;

/** 复制整个目录：跳过依赖与构建产物、跳过符号链接，只保留有内容的目录。 */
export function planCopyTree(srcDir: string, destRel: string): CopyPlan {
  const copies: FileCopy[] = [];
  const allDirs: string[] = [];
  const skippedHeavy: string[] = [];
  let skippedLinks = 0;
  const walk = (src: string, dest: string) => {
    allDirs.push(dest);
    for (const e of listDirSafe(src).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const s = path.join(src, e.name);
      const d = dest + '/' + e.name;
      if (e.isSymbolicLink()) {
        skippedLinks++;
      } else if (e.isDirectory()) {
        if (HEAVY_DIRS.has(e.name)) skippedHeavy.push(toPosix(path.relative(srcDir, s)));
        else walk(s, d);
      } else if (e.isFile()) {
        copies.push({ src: s, dest: d });
      }
    }
  };
  walk(srcDir, destRel);
  if (copies.length > MAX_PROJECT_FILES) {
    throw new OpError('工程文件超过 ' + MAX_PROJECT_FILES + ' 个，请先排除依赖目录，或直接把工程放进主题目录后再登记');
  }
  const needed = new Set<string>();
  for (const c of copies) {
    let d = path.posix.dirname(c.dest);
    while (d !== destRel && d !== '.' && !needed.has(d)) {
      needed.add(d);
      d = path.posix.dirname(d);
    }
  }
  const dirs = [destRel, ...[...needed].sort((a, b) => a.split('/').length - b.split('/').length)];
  return { copies, dirs, skippedHeavy, skippedLinks };
}

export interface AddResourcesInput {
  paths: string[];
  /** 同名冲突的处理；省略时只报告冲突，不做任何改动。 */
  onConflict?: 'keep-both' | 'skip';
}

export interface AddResourcesResult {
  /** 复制进主题目录的条目名（尚未登记）。 */
  added: string[];
  conflicts: { source: string; target: string }[];
  skippedHeavy: string[];
  skippedLinks: number;
  errors: string[];
  /** 已经在主题目录里的条目名。 */
  skippedExisting: string[];
}

function newItem(lib: Library, kind: ResourceKind, title: string, itemPath: string): ResourceItem {
  return {
    id: newResourceId(lib.resourceIds()),
    kind,
    title,
    path: itemPath,
    humanSummary: null,
    aiSummary: null,
    notes: null,
  };
}

export function planAddResources(
  lib: Library,
  topicId: string,
  input: AddResourcesInput,
): { plan: Plan | null; result: AddResourcesResult } {
  const node = lib.nodes.get(topicId);
  if (!node || node.storageType !== 'folder' || !node.folder) throw new OpError('不是资料主题');
  lib.assertWritable([topicId]);
  const dirAbs = lib.abs(node.folder);
  if (!isDirectory(dirAbs)) throw new OpError('主题目录不存在，请先重新定位');
  const result: AddResourcesResult = { added: [], conflicts: [], skippedHeavy: [], skippedLinks: 0, errors: [], skippedExisting: [] };
  const b = new PlanBuilder(lib);
  const pendingNames = new Set<string>();

  for (const raw of input.paths) {
    const src = path.resolve(raw);
    const st = statSafe(src);
    if (!st) {
      result.errors.push('找不到文件：' + src);
      continue;
    }
    const name = path.basename(src);
    if (isIgnoredName(name)) {
      result.errors.push('不能添加清单或系统文件：' + name);
      continue;
    }
    const alreadyInside = path.dirname(src) === path.resolve(dirAbs) && isInside(dirAbs, src);
    if (alreadyInside) {
      // 已经在主题目录里：不需要复制，登记与否由用户在“未登记”里确认。
      result.skippedExisting.push(name);
      continue;
    }
    const conflict = exists(path.join(dirAbs, name)) || pendingNames.has(name);
    if (conflict && !input.onConflict) {
      result.conflicts.push({ source: src, target: path.join(dirAbs, name) });
      continue;
    }
    if (conflict && input.onConflict === 'skip') continue;
    const destName = conflict ? uniqueDestName(dirAbs, name) : name;
    const destRel = node.folder + '/' + destName;
    if (st.isDirectory()) {
      const tree = planCopyTree(src, destRel);
      for (const c of tree.copies) b.copy(c.src, c.dest);
      for (const d of tree.dirs) b.createdDir(d);
      result.skippedHeavy.push(...tree.skippedHeavy);
      result.skippedLinks += tree.skippedLinks;
    } else {
      b.copy(src, destRel);
    }
    pendingNames.add(destName);
    result.added.push(destName);
  }

  result.skippedHeavy = [...new Set(result.skippedHeavy)];
  if (!result.added.length) return { plan: null, result };
  const plan = b.build('addResources', '添加 ' + result.added.length + ' 项资料到「' + node.title + '」', result);
  return { plan, result };
}

export interface ItemPatch {
  title?: string;
  /** 仅外部资源可改：重新定位库外路径或链接。 */
  path?: string;
  humanSummary?: string | null;
  notes?: string | null;
  aiSummary?: string | null;
  source?: ResourceSource | null;
  entryPoint?: string | null;
  project?: ProjectRoles | null;
  /** 用户改判目录的展示方式。 */
  kind?: 'file' | 'project' | 'folder';
}

function cleanText(v: string | null | undefined): string | null {
  if (typeof v !== 'string') return null;
  const t = v.trim();
  return t ? t : null;
}

function cleanSource(s: ResourceSource | null | undefined): ResourceSource | null {
  if (!s) return null;
  const out: ResourceSource = {};
  const url = cleanText(s.url);
  const locator = cleanText(s.locator);
  const authors = cleanText(s.authors);
  const version = cleanText(s.version);
  if (url) out.url = url;
  if (locator) out.locator = locator;
  if (authors) out.authors = authors;
  if (typeof s.year === 'number' && Number.isFinite(s.year)) out.year = Math.round(s.year);
  if (version) out.version = version;
  return Object.keys(out).length ? out : null;
}

function cleanProject(p: ProjectRoles | null | undefined): ProjectRoles | null {
  if (!p) return null;
  const out: ProjectRoles = {};
  for (const key of ['readme', 'entry', 'environment', 'sample'] as const) {
    const v = cleanText(p[key]);
    if (v) out[key] = v;
  }
  return Object.keys(out).length ? out : null;
}

export function planUpdateItem(lib: Library, topicId: string, itemId: string, patch: ItemPatch): Plan | null {
  const node = lib.nodes.get(topicId);
  const cat = lib.catalogs.get(topicId);
  if (!node || !cat) throw new OpError('主题不存在');
  const idx = cat.items.findIndex((it) => it.id === itemId);
  if (idx < 0) throw new OpError('资料条目不存在');
  lib.assertWritable([topicId]);
  const next = cloneCatalog(cat);
  const item = cloneItem(next.items[idx]);

  if (patch.title !== undefined) {
    const t = patch.title.trim();
    if (!t) throw new OpError('资料名称不能为空');
    item.title = t;
  }
  if (patch.path !== undefined) {
    if (item.kind !== 'external') throw new OpError('只有外部资源可以改路径；库内文件请用“重新定位”');
    const p = patch.path.trim();
    if (!p) throw new OpError('路径不能为空');
    item.path = p;
  }
  if (patch.humanSummary !== undefined) item.humanSummary = cleanText(patch.humanSummary);
  if (patch.notes !== undefined) item.notes = cleanText(patch.notes);
  if (patch.aiSummary !== undefined) item.aiSummary = cleanText(patch.aiSummary);
  if (patch.source !== undefined) item.source = cleanSource(patch.source);
  if (patch.entryPoint !== undefined) item.entryPoint = cleanText(patch.entryPoint);
  if (patch.project !== undefined) item.project = cleanProject(patch.project);
  if (patch.kind !== undefined) {
    if (item.kind !== 'file' && item.kind !== 'project' && item.kind !== 'folder') throw new OpError('该条目不能改判展示方式');
    item.kind = patch.kind;
  }
  next.items[idx] = item;
  const b = new PlanBuilder(lib);
  b.saveCatalog(topicId, next);
  return b.build('updateItem', '更新资料「' + item.title + '」', { topicId, itemId });
}

/** 登记库外资源：只记链接或库外路径，不复制文件。 */
export function planAddExternal(lib: Library, topicId: string, input: { path: string; title?: string }): Plan {
  const node = lib.nodes.get(topicId);
  const cat = lib.catalogs.get(topicId);
  if (!node || !cat) throw new OpError('主题不存在');
  lib.assertWritable([topicId]);
  const p = input.path.trim();
  if (!p) throw new OpError('请填写链接或库外路径');
  const isUrl = /^https?:\/\//i.test(p);
  if (!isUrl) {
    if (!path.isAbsolute(p)) throw new OpError('库外资源需要填写完整路径，或以 http 开头的链接');
    if (isInside(lib.rootDir, p)) throw new OpError('库内文件请用“添加资料”复制进主题目录');
  }
  const item = newItem(lib, 'external', input.title?.trim() || (isUrl ? p : path.basename(p)), p);
  const next = cloneCatalog(cat);
  next.items.push(item);
  const b = new PlanBuilder(lib);
  b.saveCatalog(topicId, next);
  return b.build('addExternal', '登记外部资源「' + item.title + '」', { topicId, itemId: item.id }) as Plan;
}

/** 找出引用某个原始资料的全部条目。 */
export function findReferences(
  lib: Library,
  itemId: string,
  excludeTopics?: ReadonlySet<string>,
): { topicId: string; item: ResourceItem }[] {
  const out: { topicId: string; item: ResourceItem }[] = [];
  for (const [topicId, cat] of lib.catalogs) {
    if (excludeTopics?.has(topicId)) continue;
    for (const it of cat.items) {
      if (it.kind === 'reference' && it.targetResourceId === itemId) out.push({ topicId, item: it });
    }
  }
  return out;
}

/** 移除登记：文件留在主题目录中。 */
export function planRemoveItem(lib: Library, topicId: string, itemId: string): Plan {
  const node = lib.nodes.get(topicId);
  const cat = lib.catalogs.get(topicId);
  if (!node || !cat) throw new OpError('主题不存在');
  const idx = cat.items.findIndex((it) => it.id === itemId);
  if (idx < 0) throw new OpError('资料条目不存在');
  lib.assertWritable([topicId]);
  const item = cat.items[idx];
  if (item.kind !== 'reference') {
    const refs = findReferences(lib, itemId, new Set([topicId]));
    if (refs.length) {
      const where = refs.map((r) => lib.nodes.get(r.topicId)?.title ?? r.topicId).join('、');
      throw new OpError('这份资料仍被「' + where + '」引用，请先移除那些引用');
    }
  }
  // 移除后条目会回到“未登记”，关联里指向它的依据资料将无从恢复，所以先拦下。
  const linkUsers = [...lib.nodes.values()].filter((n) => n.links.some((l) => l.sourceResourceId === itemId));
  if (linkUsers.length) {
    const where = linkUsers.map((n) => n.title).join('、');
    throw new OpError('这份资料仍被「' + where + '」的关联当作依据，请先移除那些关联');
  }
  const next = cloneCatalog(cat);
  next.items.splice(idx, 1);
  const b = new PlanBuilder(lib);
  b.saveCatalog(topicId, next);
  return b.build('removeItem', '移除登记「' + item.title + '」', { topicId, itemId }) as Plan;
}

/** 把其他主题的原始资料登记为本主题的引用。 */
export function planAddReference(lib: Library, topicId: string, targetItemId: string): Plan {
  const node = lib.nodes.get(topicId);
  const cat = lib.catalogs.get(topicId);
  if (!node || !cat) throw new OpError('主题不存在');
  const origin = lib.itemIndex.get(targetItemId);
  if (!origin) throw new OpError('目标资料不存在');
  if (origin.item.kind === 'reference' || origin.item.kind === 'external') throw new OpError('只能引用库内的原始资料');
  if (origin.topicId === topicId) throw new OpError('这份资料已经在本主题中');
  lib.assertWritable([topicId]);
  if (cat.items.some((it) => it.kind === 'reference' && it.targetResourceId === targetItemId)) {
    throw new OpError('本主题已引用过这份资料');
  }
  const next = cloneCatalog(cat);
  const item = newItem(lib, 'reference', origin.item.title, origin.item.path);
  item.targetResourceId = targetItemId;
  item.originTopicId = origin.topicId;
  next.items.push(item);
  const b = new PlanBuilder(lib);
  b.saveCatalog(topicId, next);
  return b.build('addReference', '引用「' + origin.item.title + '」到「' + node.title + '」', { topicId, itemId: item.id }) as Plan;
}

/** 重新定位：把候选文件复制进本主题目录，沿用原条目 ID、摘要和备注。 */
export function planRelink(lib: Library, topicId: string, itemId: string, candidateRel: string): Plan {
  const node = lib.nodes.get(topicId);
  const cat = lib.catalogs.get(topicId);
  if (!node || !cat || !node.folder) throw new OpError('主题不存在');
  const idx = cat.items.findIndex((it) => it.id === itemId);
  if (idx < 0) throw new OpError('资料条目不存在');
  lib.assertWritable([topicId]);
  const item = cat.items[idx];
  if (item.kind !== 'file' && item.kind !== 'project' && item.kind !== 'folder') throw new OpError('该条目不能重新定位');
  const src = lib.abs(candidateRel);
  const st = statSafe(src);
  if (!st) throw new OpError('候选文件已不存在');
  const dirAbs = lib.abs(node.folder);
  const b = new PlanBuilder(lib);
  const next = cloneCatalog(cat);
  const updated = cloneItem(item);
  if (path.dirname(path.resolve(src)) === path.resolve(dirAbs)) {
    updated.path = path.basename(src);
  } else {
    const destName = uniqueDestName(dirAbs, path.basename(item.path));
    const destRel = node.folder + '/' + destName;
    if (st.isDirectory()) {
      const tree = planCopyTree(src, destRel);
      for (const c of tree.copies) b.copy(c.src, c.dest);
      for (const d of tree.dirs) b.createdDir(d);
    } else {
      b.copy(src, destRel);
    }
    updated.path = destName;
  }
  if (st.isDirectory()) {
    updated.kind = updated.kind === 'file' ? (looksLikeProject(src) ? 'project' : 'folder') : updated.kind;
    lib.applyProjectDefaults(updated, src);
  }
  next.items[idx] = updated;
  b.saveCatalog(topicId, next);
  return b.build('relink', '重新定位「' + item.title + '」', { topicId, itemId }) as Plan;
}

export interface RegisterItemInput {
  /** 主题目录里的顶层条目名。 */
  path: string;
  /** 人工摘要，必填：写完才允许确认登记。 */
  humanSummary: string;
  title?: string;
  notes?: string | null;
  source?: ResourceSource | null;
  /** 目录可改判为项目或普通目录。 */
  kind?: 'file' | 'project' | 'folder';
  entryPoint?: string | null;
  project?: ProjectRoles | null;
}

/** 确认登记：把主题目录里的一条未登记条目写进清单。 */
export function planRegisterItem(lib: Library, topicId: string, input: RegisterItemInput): Plan {
  const node = lib.nodes.get(topicId);
  const cat = lib.catalogs.get(topicId);
  if (!node || !cat || node.storageType !== 'folder' || !node.folder) throw new OpError('不是资料主题');
  lib.assertWritable([topicId]);
  const dirAbs = lib.abs(node.folder);
  if (!isDirectory(dirAbs)) throw new OpError('主题目录不存在，请先重新定位');
  const name = (input.path ?? '').trim();
  if (!name || name === '.' || name === '..' || name.includes('/') || name.includes('\\')) throw new OpError('资料路径不合法');
  if (isIgnoredName(name)) throw new OpError('不能登记清单或系统文件');
  const abs = path.join(dirAbs, name);
  const st = statSafe(abs);
  if (!st) throw new OpError('主题目录里已经没有这个文件：' + name);
  if (cat.items.some((it) => (it.kind === 'file' || it.kind === 'project' || it.kind === 'folder') && it.path === name)) {
    throw new OpError('这份资料已经登记过了');
  }
  const summary = cleanText(input.humanSummary);
  if (!summary) throw new OpError('请先写人工摘要，再确认登记');
  const isDir = st.isDirectory();
  let kind: ResourceKind = isDir ? (looksLikeProject(abs) ? 'project' : 'folder') : 'file';
  if (input.kind) {
    if (input.kind === 'file' && isDir) throw new OpError('目录不能登记为文件');
    if ((input.kind === 'project' || input.kind === 'folder') && !isDir) throw new OpError('文件不能登记为目录');
    kind = input.kind;
  }
  const item = lib.makeItem(dirAbs, name);
  item.kind = kind;
  const title = cleanText(input.title);
  if (title) item.title = title;
  item.humanSummary = summary;
  item.notes = cleanText(input.notes);
  item.source = cleanSource(input.source);
  if (input.entryPoint !== undefined) item.entryPoint = cleanText(input.entryPoint);
  if (input.project !== undefined) item.project = cleanProject(input.project);
  if (isDir) lib.applyProjectDefaults(item, abs);
  const next = cloneCatalog(cat);
  next.items.push(item);
  const b = new PlanBuilder(lib);
  b.saveCatalog(topicId, next);
  return b.build('registerItem', '登记「' + item.title + '」', { topicId, itemId: item.id }) as Plan;
}
