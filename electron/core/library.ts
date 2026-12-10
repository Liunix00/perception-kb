
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  FORMAT_VERSION,
  type CatalogDoc,
  type FileWrite,
  type HistoryInfo,
  type ItemStatus,
  type MapDoc,
  type NodeRecord,
  type Placement,
  type Problem,
  type ProblemCode,
  type ProblemSeverity,
  type ResourceItem,
  type ResourceKind,
  type Snapshot,
  type TrashManifest,
} from './types';
import {
  canonicalJson,
  exists,
  fingerprintFile,
  isDirectory,
  isIgnoredName,
  isTempName,
  listDirSafe,
  looksLikeProject,
  readText,
  statSafe,
  writeFileAtomic,
  writeJsonAtomic,
  type FingerprintCacheEntry,
} from './fsutil';
import { fromPosix, isInside, isSafeRelPath, parseFolderName, stripExtension, toPosix } from './paths';
import { newLibraryId, newNodeId, newResourceId } from './ids';
import { validateDoc } from './validate';
import { OpError } from './errors';
import { SCHEMA_FILES } from './schema';
import { itemExtrasOf, manifestExtrasOf, nodeExtrasOf, serializeCatalog, serializeItem, serializeManifest, serializeNode } from './serialize';
import { isBranchColor } from './colors';

export const MAP_FILE = 'map.json';
export const NODES_DIR = 'nodes';
export const TOPICS_DIR = 'topics';
export const TRASH_DIR = 'trash';
export const SCHEMA_DIR = 'schema';
export const LOCAL_DIR = '.local';
export const CATALOG_FILE = 'catalog.json';
export const MANIFEST_FILE = 'manifest.json';
export const README_FILE = 'README.md';

export const ROOT_TITLE = '感知工程师面试';
export const INITIAL_TOPICS = [
  'Camera 光电成像',
  'Calibration、线性代数与矩阵变换',
  'FF Stereo',
  'YOLO 目标检测',
  'FoundationPose',
  'ROS 软件通信',
];

export function isLibraryDir(dir: string): boolean {
  return !!statSafe(path.join(dir, MAP_FILE));
}

export function absOf(rootDir: string, rel: string): string {
  return path.join(rootDir, fromPosix(rel));
}

export function cloneNode(n: NodeRecord): NodeRecord {
  return {
    ...n,
    aliases: [...n.aliases],
    placement: { ...n.placement },
    links: n.links.map((l) => ({ ...l })),
  };
}

export function cloneItem(it: ResourceItem): ResourceItem {
  return {
    ...it,
    source: it.source ? { ...it.source } : it.source,
    project: it.project ? { ...it.project } : it.project,
  };
}

export function cloneCatalog(c: CatalogDoc): CatalogDoc {
  return { ...c, items: c.items.map(cloneItem) };
}

function normalizePlacement(p: Placement): Placement {
  switch (p.kind) {
    case 'root':
      return { kind: 'root' };
    case 'child':
      return { kind: 'child', parentId: p.parentId, order: p.order };
    case 'free':
      return { kind: 'free', x: p.x, y: p.y };
    case 'trash':
      return { kind: 'trash', trashId: p.trashId };
  }
}

function normalizeNode(value: NodeRecord): NodeRecord {
  return {
    id: value.id,
    title: typeof value.title === 'string' ? value.title : '',
    aliases: Array.isArray(value.aliases) ? value.aliases.filter((a) => typeof a === 'string') : [],
    storageType: value.storageType === 'folder' ? 'folder' : 'text',
    kind: typeof value.kind === 'string' ? value.kind : '',
    placement: normalizePlacement(value.placement),
    folder: typeof value.folder === 'string' && value.folder ? value.folder : null,
    note: typeof value.note === 'string' ? value.note : '',
    branchColor: isBranchColor(value.branchColor) ? value.branchColor : undefined,
    links: Array.isArray(value.links)
      ? value.links
          .filter((l) => l && typeof l === 'object' && typeof l.targetNodeId === 'string')
          .map((l) => ({
            type: l.type,
            targetNodeId: l.targetNodeId,
            sourceResourceId: l.sourceResourceId ?? null,
            locator: l.locator ?? null,
            note: l.note ?? null,
          }))
      : [],
  };
}

function normalizeItem(value: ResourceItem): ResourceItem {
  const out: ResourceItem = {
    id: value.id,
    kind: value.kind,
    title: typeof value.title === 'string' ? value.title : '',
    path: typeof value.path === 'string' ? value.path : '',
    humanSummary: typeof value.humanSummary === 'string' ? value.humanSummary : null,
    aiSummary: typeof value.aiSummary === 'string' ? value.aiSummary : null,
    notes: typeof value.notes === 'string' ? value.notes : null,
  };
  if (value.entryPoint != null) out.entryPoint = value.entryPoint;
  if (value.source && typeof value.source === 'object') out.source = { ...value.source };
  if (typeof value.fingerprint === 'string') out.fingerprint = value.fingerprint;
  if (value.targetResourceId != null) out.targetResourceId = value.targetResourceId;
  if (value.originTopicId != null) out.originTopicId = value.originTopicId;
  if (value.project && typeof value.project === 'object') out.project = { ...value.project };
  return out;
}

function normalizeManifest(value: TrashManifest): TrashManifest {
  return {
    id: value.id,
    branchRootId: value.branchRootId,
    previousPlacement: normalizePlacement(value.previousPlacement),
    originalPath: Array.isArray(value.originalPath) ? value.originalPath.filter((s) => typeof s === 'string') : [],
    removedAt: typeof value.removedAt === 'string' ? value.removedAt : '',
  };
}

export interface ScanResult {
  newItems: ResourceItem[];
  kindChanges: { id: string; kind: ResourceKind }[];
  signature: string;
}

/** 内存中的整库模型。所有修改都通过 applyWrites 落到磁盘后再回填。 */
export class Library {
  readonly rootDir: string;
  map: MapDoc = { formatVersion: FORMAT_VERSION, libraryId: '', rootNodeId: '' };
  readonly nodes = new Map<string, NodeRecord>();
  readonly nodeFiles = new Map<string, string>();
  readonly catalogs = new Map<string, CatalogDoc>();
  readonly trash = new Map<string, TrashManifest>();
  readonly trashFiles = new Map<string, string>();
  /** JSON 文档的原始文本，撤销时逐字还原。 */
  readonly raw = new Map<string, string>();
  readonly children = new Map<string, string[]>();
  readonly itemStatus = new Map<string, ItemStatus>();
  readonly itemIndex = new Map<string, { topicId: string; item: ResourceItem }>();
  readonly fpCache = new Map<string, FingerprintCacheEntry>();
  readonly topicSignatures = new Map<string, string>();
  blocked = new Set<string>();
  readOnly = false;
  revision = '';
  scanSignature = '';

  private diskProblems: Problem[] = [];
  private semanticProblems: Problem[] = [];
  private diskBlocked = new Set<string>();
  private nodeExtras = new Map<string, Record<string, unknown>>();
  private itemExtras = new Map<string, Record<string, unknown>>();
  private manifestExtras = new Map<string, Record<string, unknown>>();
  private repairs: { rel: string; text: string }[] = [];
  private problemSeq = 0;
  private usedProblemIds = new Set<string>();

  constructor(rootDir: string) {
    this.rootDir = path.resolve(rootDir);
  }

  // ---------- 打开与新建 ----------

  static open(rootDir: string): Library {
    if (!isLibraryDir(rootDir)) throw new Error('该目录不是知识库（缺少 map.json）');
    const lib = new Library(rootDir);
    lib.load();
    lib.applyRepairs();
    return lib;
  }

  static create(rootDir: string, opts: { rootTitle?: string } = {}): Library {
    const dir = path.resolve(rootDir);
    if (isLibraryDir(dir)) throw new Error('该目录已经是知识库');
    const leftovers = listDirSafe(dir)
      .map((e) => e.name)
      .filter((n) => !['.git', '.gitignore', '.DS_Store', 'Thumbs.db'].includes(n));
    if (leftovers.length) throw new Error('请选择空目录来新建知识库（目录中已有：' + leftovers.slice(0, 5).join('、') + '）');
    fs.mkdirSync(dir, { recursive: true });

    const rootId = newNodeId(new Set());
    const ids = new Set<string>([rootId]);
    const nodes: NodeRecord[] = [
      {
        id: rootId,
        title: opts.rootTitle?.trim() || ROOT_TITLE,
        aliases: [],
        storageType: 'text',
        kind: '总根',
        placement: { kind: 'root' },
        folder: null,
        note: '',
        links: [],
      },
    ];
    const catalogs: { folder: string; doc: CatalogDoc }[] = [];
    INITIAL_TOPICS.forEach((title, i) => {
      const id = newNodeId(ids);
      ids.add(id);
      const folder = TOPICS_DIR + '/' + id + '__' + title;
      nodes.push({
        id,
        title,
        aliases: [],
        storageType: 'folder',
        kind: '方向',
        placement: { kind: 'child', parentId: rootId, order: (i + 1) * 10 },
        folder,
        note: '',
        links: [],
        branchColor: i,
      });
      catalogs.push({ folder, doc: { formatVersion: FORMAT_VERSION, topicId: id, items: [] } });
    });

    for (const [name, schema] of Object.entries(SCHEMA_FILES)) {
      writeJsonAtomic(path.join(dir, SCHEMA_DIR, name), schema);
    }
    writeFileAtomic(path.join(dir, README_FILE), libraryReadme(nodes[0].title));
    const gitignore = path.join(dir, '.gitignore');
    if (!exists(gitignore)) writeFileAtomic(gitignore, LOCAL_DIR + '/\n');
    writeJsonAtomic(path.join(dir, MAP_FILE), {
      formatVersion: FORMAT_VERSION,
      libraryId: newLibraryId(),
      rootNodeId: rootId,
    } satisfies MapDoc);
    for (const n of nodes) writeJsonAtomic(path.join(dir, NODES_DIR, n.id + '.json'), serializeNode(n));
    for (const c of catalogs) writeJsonAtomic(path.join(dir, fromPosix(c.folder), CATALOG_FILE), serializeCatalog(c.doc));

    return Library.open(dir);
  }

  // ---------- 磁盘读取 ----------

  load(): void {
    const root = this.rootDir;
    this.nodes.clear();
    this.nodeFiles.clear();
    this.catalogs.clear();
    this.trash.clear();
    this.trashFiles.clear();
    this.raw.clear();
    this.nodeExtras.clear();
    this.itemExtras.clear();
    this.manifestExtras.clear();
    this.topicSignatures.clear();
    this.blocked.clear();
    this.diskBlocked = new Set();
    this.diskProblems = [];
    this.semanticProblems = [];
    this.repairs = [];
    this.readOnly = false;
    this.usedProblemIds = new Set();
    this.problemSeq = 0;

    const add = (severity: ProblemSeverity, code: ProblemCode, message: string, extra: Partial<Problem> = {}) => {
      let id = code + ':' + (extra.nodeIds?.join(',') ?? extra.paths?.join(',') ?? String(++this.problemSeq));
      while (this.usedProblemIds.has(id)) id += '#' + ++this.problemSeq;
      this.usedProblemIds.add(id);
      this.diskProblems.push({ id, severity, code, message, ...extra });
    };

    // 1. 库入口
    const mapText = readText(path.join(root, MAP_FILE));
    if (mapText === null) {
      this.readOnly = true;
      add('error', 'map-unreadable', '缺少 map.json，无法识别为知识库。', { paths: [MAP_FILE] });
    } else {
      this.raw.set(MAP_FILE, mapText);
      let value: unknown;
      let ok = true;
      try {
        value = JSON.parse(mapText);
      } catch (err) {
        ok = false;
        this.readOnly = true;
        add('error', 'json-parse', '无法解析 map.json：' + (err as Error).message, { paths: [MAP_FILE] });
      }
      if (ok) {
        const verr = validateDoc('map', value);
        if (verr) {
          this.readOnly = true;
          add('error', 'schema-invalid', 'map.json 字段不符合格式：' + verr, { paths: [MAP_FILE] });
        } else {
          this.map = value as MapDoc;
          if (this.map.formatVersion > FORMAT_VERSION) {
            this.readOnly = true;
            add(
              'error',
              'schema-invalid',
              '库的格式版本 ' + this.map.formatVersion + ' 高于本应用支持的版本 ' + FORMAT_VERSION + '，已暂停写入。',
              { paths: [MAP_FILE] },
            );
          }
        }
      }
    }

    // 2. 节点记录
    for (const e of listDirSafe(path.join(root, NODES_DIR))) {
      if (!e.isFile() || !e.name.endsWith('.json') || isTempName(e.name)) continue;
      const rel = NODES_DIR + '/' + e.name;
      const text = readText(path.join(root, NODES_DIR, e.name));
      if (text === null) continue;
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch (err) {
        add('error', 'json-parse', '无法解析 ' + rel + '：' + (err as Error).message, { paths: [rel] });
        continue;
      }
      const verr = validateDoc('node', value);
      if (verr) {
        add('error', 'schema-invalid', rel + ' 字段不符合格式：' + verr, { paths: [rel] });
        continue;
      }
      const node = normalizeNode(value as NodeRecord);
      if (this.nodes.has(node.id)) {
        const first = this.nodeFiles.get(node.id) as string;
        add('error', 'duplicate-id', '节点 ID 重复：' + node.id + '（' + first + ' 与 ' + rel + '）', {
          nodeIds: [node.id],
          paths: [first, rel],
        });
        this.diskBlocked.add(node.id);
        continue;
      }
      this.nodes.set(node.id, node);
      this.nodeFiles.set(node.id, rel);
      this.raw.set(rel, text);
      this.nodeExtras.set(node.id, nodeExtrasOf(value as object));
    }

    // 3. 回收清单
    for (const e of listDirSafe(path.join(root, TRASH_DIR))) {
      if (!e.isDirectory() || isTempName(e.name)) continue;
      const rel = TRASH_DIR + '/' + e.name + '/' + MANIFEST_FILE;
      const text = readText(path.join(root, TRASH_DIR, e.name, MANIFEST_FILE));
      if (text === null) {
        add('warning', 'trash-mismatch', '回收目录 ' + e.name + ' 缺少 manifest.json。', { paths: [rel] });
        continue;
      }
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch (err) {
        add('error', 'json-parse', '无法解析 ' + rel + '：' + (err as Error).message, { paths: [rel] });
        continue;
      }
      const verr = validateDoc('manifest', value);
      if (verr) {
        add('error', 'schema-invalid', rel + ' 字段不符合格式：' + verr, { paths: [rel] });
        continue;
      }
      const m = normalizeManifest(value as TrashManifest);
      if (m.id !== e.name) {
        add('warning', 'trash-mismatch', '回收清单 ID ' + m.id + ' 与目录名 ' + e.name + ' 不一致。', { paths: [rel] });
      }
      if (this.trash.has(m.id)) {
        add('error', 'trash-mismatch', '回收清单重复：' + m.id, { paths: [rel, this.trashFiles.get(m.id) as string] });
        continue;
      }
      this.trash.set(m.id, m);
      this.trashFiles.set(m.id, rel);
      this.raw.set(rel, text);
      this.manifestExtras.set(m.id, manifestExtrasOf(value as object));
    }

    // 4. 主题目录核对：目录被改名时按唯一 ID 前缀重新定位
    const topicsAbs = path.join(root, TOPICS_DIR);
    const topicDirs = listDirSafe(topicsAbs)
      .filter((e) => e.isDirectory() && !isTempName(e.name))
      .map((e) => e.name);
    const byPrefix = new Map<string, string[]>();
    for (const name of topicDirs) {
      const p = parseFolderName(name);
      if (!p) continue;
      const list = byPrefix.get(p.id) ?? [];
      list.push(name);
      byPrefix.set(p.id, list);
    }
    const usedDirs = new Set<string>();
    for (const node of this.nodes.values()) {
      if (node.storageType !== 'folder' || !node.folder || this.diskBlocked.has(node.id)) continue;
      const prefix = TOPICS_DIR + '/';
      const dirName = node.folder.startsWith(prefix) ? node.folder.slice(prefix.length) : null;
      if (!dirName || dirName.includes('/')) {
        add('error', 'folder-outside', '「' + node.title + '」的主题目录越出 topics/：' + node.folder, {
          nodeIds: [node.id],
          paths: [node.folder],
        });
        this.diskBlocked.add(node.id);
        continue;
      }
      const candidates = byPrefix.get(node.id) ?? [];
      const candidateList = candidates.map((name) => ({ label: name, path: TOPICS_DIR + '/' + name }));
      if (isDirectory(path.join(root, fromPosix(node.folder)))) {
        usedDirs.add(dirName);
        if (candidates.length > 1) {
          add('warning', 'folder-ambiguous', '「' + node.title + '」有多个同 ID 的目录，当前绑定 ' + dirName + '。', {
            nodeIds: [node.id],
            paths: [node.folder],
            candidates: candidateList,
          });
        }
      } else if (candidates.length === 1) {
        node.folder = TOPICS_DIR + '/' + candidates[0];
        usedDirs.add(candidates[0]);
        const rel = this.nodePath(node.id);
        const text = canonicalJson(serializeNode(node, this.nodeExtras.get(node.id)));
        this.raw.set(rel, text);
        this.repairs.push({ rel, text });
        add('info', 'folder-relocated', '「' + node.title + '」的目录已按 ID 重新定位为 ' + node.folder + '。', {
          nodeIds: [node.id],
          paths: [node.folder],
        });
      } else if (candidates.length > 1) {
        // 原目录不在、又有多个候选：无法判断该绑定哪一个，暂停对该主题的写入，等人工选择。
        add('error', 'folder-ambiguous', '「' + node.title + '」的原目录不存在，且有多个同 ID 的候选目录，请人工选择。', {
          nodeIds: [node.id],
          paths: [node.folder],
          candidates: candidateList,
        });
        this.diskBlocked.add(node.id);
      } else {
        add('warning', 'folder-missing', '「' + node.title + '」的目录需要重新定位：' + node.folder, {
          nodeIds: [node.id],
          paths: [node.folder],
        });
      }
    }
    for (const name of topicDirs) {
      if (!usedDirs.has(name)) {
        add('info', 'orphan-folder', 'topics/ 下有未被任何主题引用的目录：' + name, { paths: [TOPICS_DIR + '/' + name] });
      }
    }

    // 5. 资料清单
    for (const node of this.nodes.values()) {
      if (node.storageType !== 'folder' || !node.folder) continue;
      const rel = node.folder + '/' + CATALOG_FILE;
      const text = readText(absOf(root, rel));
      if (text === null) {
        this.catalogs.set(node.id, { formatVersion: FORMAT_VERSION, topicId: node.id, items: [] });
        if (isDirectory(absOf(root, node.folder))) {
          const fresh = canonicalJson(serializeCatalog(this.catalogs.get(node.id) as CatalogDoc));
          this.raw.set(rel, fresh);
          this.repairs.push({ rel, text: fresh });
          add('info', 'catalog-missing', '「' + node.title + '」缺少资料清单，已重建空清单。', { nodeIds: [node.id], paths: [rel] });
        }
        continue;
      }
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch (err) {
        add('error', 'json-parse', '无法解析 ' + rel + '：' + (err as Error).message, { paths: [rel], nodeIds: [node.id] });
        this.catalogs.set(node.id, { formatVersion: FORMAT_VERSION, topicId: node.id, items: [] });
        this.diskBlocked.add(node.id);
        continue;
      }
      const verr = validateDoc('catalog', value);
      if (verr) {
        add('error', 'schema-invalid', rel + ' 字段不符合格式：' + verr, { paths: [rel], nodeIds: [node.id] });
        this.catalogs.set(node.id, { formatVersion: FORMAT_VERSION, topicId: node.id, items: [] });
        this.diskBlocked.add(node.id);
        continue;
      }
      const cat = value as CatalogDoc;
      if (cat.topicId !== node.id) {
        add('warning', 'schema-invalid', rel + ' 的 topicId ' + cat.topicId + ' 与节点 ' + node.id + ' 不一致。', {
          paths: [rel],
          nodeIds: [node.id],
        });
      }
      const items = cat.items.map(normalizeItem);
      this.catalogs.set(node.id, { formatVersion: cat.formatVersion, topicId: cat.topicId, items });
      this.raw.set(rel, text);
      for (const it of items) this.itemExtras.set(it.id, itemExtrasOf(it as unknown as object));
    }

    this.reindex();
  }

  /** 把加载时发现的问题修回磁盘（目录重新定位、重建空清单）。 */
  private applyRepairs(): void {
    for (const r of this.repairs) {
      writeFileAtomic(absOf(this.rootDir, r.rel), r.text);
    }
    this.repairs = [];
  }

  /** 重新读取磁盘内容。返回内容是否与之前不同。 */
  reloadFromDisk(): boolean {
    const prevRevision = this.revision;
    const prevSignature = this.scanSignature;
    this.load();
    this.applyRepairs();
    this.scanAll({ register: false });
    return prevRevision !== this.revision || prevSignature !== this.scanSignature;
  }

  // ---------- 派生索引与语义校验 ----------

  reindex(): void {
    this.semanticProblems = [];
    this.blocked = new Set(this.diskBlocked);
    let seq = 0;
    const used = new Set<string>();
    const add = (severity: ProblemSeverity, code: ProblemCode, message: string, extra: Partial<Problem> = {}) => {
      let id = code + ':' + (extra.nodeIds?.join(',') ?? extra.paths?.join(',') ?? String(++seq));
      while (used.has(id)) id += '#' + ++seq;
      used.add(id);
      this.semanticProblems.push({ id, severity, code, message, ...extra });
    };

    // 总根
    const rootNode = this.nodes.get(this.map.rootNodeId);
    if (!rootNode) {
      this.readOnly = true;
      add('error', 'missing-root', '总根节点 ' + this.map.rootNodeId + ' 不存在，已暂停写入。', { nodeIds: [this.map.rootNodeId] });
    } else if (rootNode.placement.kind !== 'root') {
      this.readOnly = true;
      add('error', 'root-invalid', '总根节点的位置不是 root，已暂停写入。', { nodeIds: [rootNode.id] });
    }
    for (const n of this.nodes.values()) {
      if (n.placement.kind === 'root' && n.id !== this.map.rootNodeId) {
        this.readOnly = true;
        add('error', 'root-invalid', '出现了第二个总根「' + n.title + '」，已暂停写入。', { nodeIds: [n.id] });
      }
    }

    // 上级存在与成环
    for (const n of this.nodes.values()) {
      if (n.placement.kind !== 'child') continue;
      if (!this.nodes.has(n.placement.parentId)) {
        add('error', 'missing-parent', '「' + n.title + '」的上级 ' + n.placement.parentId + ' 不存在。', { nodeIds: [n.id] });
        this.blocked.add(n.id);
      }
    }
    const state = new Map<string, 0 | 1 | 2>();
    for (const id of this.nodes.keys()) {
      if (state.get(id) === 2) continue;
      const chain: string[] = [];
      let cur: string | undefined = id;
      while (cur !== undefined) {
        const st = state.get(cur) ?? 0;
        if (st === 2) break;
        if (st === 1) {
          const cyc = chain.slice(chain.indexOf(cur));
          for (const c of cyc) this.blocked.add(c);
          add('error', 'cycle', '主上级关系成环：' + cyc.map((c) => this.nodes.get(c)?.title ?? c).join(' → '), { nodeIds: cyc });
          break;
        }
        state.set(cur, 1);
        chain.push(cur);
        const p: Placement | undefined = this.nodes.get(cur)?.placement;
        cur = p && p.kind === 'child' ? p.parentId : undefined;
      }
      for (const c of chain) state.set(c, 2);
    }

    // 知识关联
    for (const n of this.nodes.values()) {
      for (const l of n.links) {
        if (!this.nodes.has(l.targetNodeId)) {
          add('warning', 'broken-link', '「' + n.title + '」关联到不存在的主题 ' + l.targetNodeId + '。', {
            nodeIds: [n.id, l.targetNodeId],
          });
        }
      }
    }

    // 回收清单与分支根
    for (const m of this.trash.values()) {
      const n = this.nodes.get(m.branchRootId);
      if (!n) {
        add('error', 'trash-mismatch', '回收清单 ' + m.id + ' 指向的分支根 ' + m.branchRootId + ' 不存在。', {
          nodeIds: [m.branchRootId],
          paths: [this.trashFiles.get(m.id) as string],
        });
      } else if (n.placement.kind !== 'trash' || n.placement.trashId !== m.id) {
        add('error', 'trash-mismatch', '回收清单 ' + m.id + ' 与分支根「' + n.title + '」的当前位置不对应。', {
          nodeIds: [n.id],
          paths: [this.trashFiles.get(m.id) as string],
        });
        this.blocked.add(n.id);
      }
    }
    for (const n of this.nodes.values()) {
      if (n.placement.kind === 'trash' && !this.trash.has(n.placement.trashId)) {
        add('error', 'trash-mismatch', '「' + n.title + '」位于回收站 ' + n.placement.trashId + '，但找不到对应的回收清单。', {
          nodeIds: [n.id],
        });
        this.blocked.add(n.id);
      }
    }

    // 子节点顺序与资料索引
    this.children.clear();
    for (const n of this.nodes.values()) {
      if (n.placement.kind !== 'child') continue;
      if (!this.nodes.has(n.placement.parentId)) continue;
      const list = this.children.get(n.placement.parentId) ?? [];
      list.push(n.id);
      this.children.set(n.placement.parentId, list);
    }
    for (const list of this.children.values()) {
      list.sort((a, b) => {
        const pa = this.nodes.get(a)?.placement;
        const pb = this.nodes.get(b)?.placement;
        const oa = pa && pa.kind === 'child' ? pa.order : 0;
        const ob = pb && pb.kind === 'child' ? pb.order : 0;
        return oa !== ob ? oa - ob : a < b ? -1 : a > b ? 1 : 0;
      });
    }

    this.itemIndex.clear();
    const dupItems = new Map<string, string[]>();
    for (const [topicId, cat] of this.catalogs) {
      for (const it of cat.items) {
        const hit = this.itemIndex.get(it.id);
        if (hit) {
          const list = dupItems.get(it.id) ?? [hit.topicId];
          list.push(topicId);
          dupItems.set(it.id, list);
          continue;
        }
        this.itemIndex.set(it.id, { topicId, item: it });
        const node = this.nodes.get(topicId);
        if (it.kind === 'file' || it.kind === 'project' || it.kind === 'folder') {
          if (!isSafeRelPath(it.path)) {
            add('error', 'resource-path-invalid', '「' + it.title + '」的路径越出主题目录：' + it.path, { nodeIds: [topicId] });
          } else if (node && node.folder) {
            const target = path.resolve(this.abs(node.folder), fromPosix(it.path));
            if (!isInside(this.abs(node.folder), target)) {
              add('error', 'resource-path-invalid', '「' + it.title + '」的路径越出主题目录：' + it.path, { nodeIds: [topicId] });
            }
          }
        }
      }
    }
    for (const [itemId, topics] of dupItems) {
      add('error', 'resource-id-duplicate', '资料 ID 重复：' + itemId + '（涉及主题 ' + topics.join('、') + '）', { nodeIds: topics });
      for (const t of topics) this.blocked.add(t);
    }
    for (const n of this.nodes.values()) {
      for (const l of n.links) {
        if (l.sourceResourceId && !this.itemIndex.has(l.sourceResourceId)) {
          add('warning', 'link-resource-missing', '「' + n.title + '」的关联依据资料 ' + l.sourceResourceId + ' 不存在。', { nodeIds: [n.id] });
        }
      }
    }

    this.revision = this.computeRevision();
  }

  private computeRevision(): string {
    const h = crypto.createHash('sha1');
    for (const key of [...this.raw.keys()].sort()) {
      h.update(key);
      h.update('\u0000');
      h.update(this.raw.get(key) as string);
      h.update('\u0000');
    }
    return h.digest('hex');
  }

  get problems(): Problem[] {
    return [...this.diskProblems, ...this.semanticProblems];
  }

  /** JSON 文档在磁盘上的原始文本；不存在返回 null。 */
  rawText(rel: string): string | null {
    return this.raw.get(rel) ?? null;
  }

  /** 涉及的结构（整棵子树与上级链）有错误时拒绝写入。 */
  assertWritable(ids: string[]): void {
    if (this.readOnly) throw new OpError('库存在结构性问题，已暂停写入。请先在“库体检”中处理。');
    for (const id of ids) {
      for (const n of this.subtree(id)) {
        if (this.blocked.has(n)) {
          throw new OpError('「' + (this.nodes.get(n)?.title ?? n) + '」所在结构有问题，已暂停写入。请先在“库体检”中处理。');
        }
      }
      let cur = this.nodes.get(id);
      const seen = new Set<string>();
      while (cur && cur.placement.kind === 'child' && !seen.has(cur.id)) {
        seen.add(cur.id);
        if (this.blocked.has(cur.id)) {
          throw new OpError('「' + cur.title + '」所在结构有问题，已暂停写入。请先在“库体检”中处理。');
        }
        cur = this.nodes.get(cur.placement.parentId);
      }
    }
  }

  // ---------- 路径 ----------

  nodePath(id: string): string {
    return this.nodeFiles.get(id) ?? NODES_DIR + '/' + id + '.json';
  }

  catalogPath(topicId: string): string | null {
    const n = this.nodes.get(topicId);
    return n && n.folder ? n.folder + '/' + CATALOG_FILE : null;
  }

  manifestPath(trashId: string): string {
    return this.trashFiles.get(trashId) ?? TRASH_DIR + '/' + trashId + '/' + MANIFEST_FILE;
  }

  abs(rel: string): string {
    return absOf(this.rootDir, rel);
  }

  /** 主题目录的绝对路径（目录不存在时仍返回预期位置）。 */
  topicDir(topicId: string): string | null {
    const n = this.nodes.get(topicId);
    return n && n.folder ? this.abs(n.folder) : null;
  }

  // ---------- 树 ----------

  childrenOf(id: string): string[] {
    return this.children.get(id) ?? [];
  }

  /** 含自身在内的整棵子树。 */
  subtree(id: string): string[] {
    const out: string[] = [];
    const stack = [id];
    const seen = new Set<string>();
    while (stack.length) {
      const cur = stack.pop() as string;
      if (seen.has(cur)) continue;
      seen.add(cur);
      out.push(cur);
      for (const c of this.childrenOf(cur)) stack.push(c);
    }
    return out;
  }

  isDescendant(candidate: string, ancestor: string): boolean {
    if (candidate === ancestor) return true;
    let cur = this.nodes.get(candidate);
    const seen = new Set<string>();
    while (cur && cur.placement.kind === 'child') {
      if (seen.has(cur.id)) return false;
      seen.add(cur.id);
      if (cur.placement.parentId === ancestor) return true;
      cur = this.nodes.get(cur.placement.parentId);
    }
    return false;
  }

  /** 沿主上级链走到根，返回分支根节点 ID。 */
  branchRootOf(id: string): string | null {
    let cur = this.nodes.get(id);
    if (!cur) return null;
    const seen = new Set<string>();
    while (cur.placement.kind === 'child') {
      if (seen.has(cur.id)) return null;
      seen.add(cur.id);
      const parent = this.nodes.get(cur.placement.parentId);
      if (!parent) return null;
      cur = parent;
    }
    return cur.id;
  }

  /** 全库层级：总根为第 0 级；不在主图中返回 null。 */
  levelOf(id: string): number | null {
    let cur = this.nodes.get(id);
    if (!cur) return null;
    let level = 0;
    const seen = new Set<string>();
    while (cur.placement.kind === 'child') {
      if (seen.has(cur.id)) return null;
      seen.add(cur.id);
      const parent = this.nodes.get(cur.placement.parentId);
      if (!parent) return null;
      cur = parent;
      level++;
    }
    return cur.placement.kind === 'root' ? level : null;
  }

  /** 从分支根到该节点的标题链。 */
  titleChain(id: string): string[] {
    const titles: string[] = [];
    let cur = this.nodes.get(id);
    const seen = new Set<string>();
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      titles.unshift(cur.title);
      if (cur.placement.kind !== 'child') break;
      cur = this.nodes.get(cur.placement.parentId);
    }
    return titles;
  }

  /** 用于回收清单的来源路径：主图给全路径，自由分支标注“自由分支”。 */
  originalPathOf(id: string): string[] {
    const chain = this.titleChain(id);
    const root = this.branchRootOf(id);
    const rn = root ? this.nodes.get(root) : undefined;
    if (rn && rn.placement.kind === 'free') return ['自由分支', ...chain];
    if (rn && rn.placement.kind === 'trash') return ['回收站', ...chain];
    return chain;
  }

  // ---------- 资料状态 ----------

  resourceIds(): Set<string> {
    return new Set(this.itemIndex.keys());
  }

  makeItem(dirAbs: string, name: string, taken?: Set<string>): ResourceItem {
    const fileAbs = path.join(dirAbs, name);
    const st = statSafe(fileAbs);
    const isDir = !!st && st.isDirectory();
    const kind: ResourceKind = isDir ? (looksLikeProject(fileAbs) ? 'project' : 'folder') : 'file';
    const item: ResourceItem = {
      id: newResourceId(taken ?? this.resourceIds()),
      kind,
      title: isDir ? name : stripExtension(name),
      path: name,
      humanSummary: null,
      aiSummary: null,
      notes: null,
    };
    if (kind === 'file' && st && st.isFile()) {
      item.fingerprint = fingerprintFile(fileAbs, st, this.fpCache, toPosix(path.relative(this.rootDir, fileAbs)));
    }
    if (isDir) this.applyProjectDefaults(item, fileAbs);
    return item;
  }

  /** 工程条目默认把 README 记为入口，用户可改。 */
  applyProjectDefaults(item: ResourceItem, dirAbs: string): void {
    const readme = listDirSafe(dirAbs).find((e) => e.isFile() && /^readme(\.(md|txt|rst))?$/i.test(e.name));
    if (readme && !item.entryPoint) item.entryPoint = readme.name;
    if (readme && !item.project) item.project = { readme: readme.name };
  }

  private computeStatus(topicId: string, item: ResourceItem): ItemStatus {
    if (item.kind === 'reference') {
      const origin = item.targetResourceId ? this.itemIndex.get(item.targetResourceId) : undefined;
      if (!origin || origin.item.kind === 'reference' || origin.item.kind === 'external') {
        return { exists: false, changed: false, origin: null };
      }
      const st = this.computeStatus(origin.topicId, origin.item);
      return { ...st, origin: { topicId: origin.topicId, itemId: origin.item.id } };
    }
    if (item.kind === 'external') {
      if (/^https?:\/\//i.test(item.path)) return { exists: true, changed: false, resolvedPath: item.path };
      return { exists: exists(item.path), changed: false, resolvedPath: item.path };
    }
    const node = this.nodes.get(topicId);
    if (!node || !node.folder) return { exists: false, changed: false };
    const fileAbs = path.join(this.abs(node.folder), fromPosix(item.path));
    const st = statSafe(fileAbs);
    if (!st) return { exists: false, changed: false };
    const status: ItemStatus = {
      exists: true,
      changed: false,
      isDirectory: st.isDirectory(),
      size: st.size,
      mtime: st.mtimeMs,
      resolvedPath: fileAbs,
    };
    if (st.isFile()) {
      const fp = fingerprintFile(fileAbs, st, this.fpCache, toPosix(path.relative(this.rootDir, fileAbs)));
      status.changed = !!item.fingerprint && item.fingerprint !== fp;
    }
    return status;
  }

  /** 核对一个主题的实际目录；register 为真时登记新出现的文件。 */
  scanTopic(topicId: string, opts: { register: boolean }): ScanResult {
    const node = this.nodes.get(topicId);
    const cat = this.catalogs.get(topicId);
    const out: ScanResult = { newItems: [], kindChanges: [], signature: '' };
    if (!node || !cat || node.storageType !== 'folder' || !node.folder) return out;
    const dirAbs = this.abs(node.folder);
    const dirOk = isDirectory(dirAbs);
    const entries = dirOk ? listDirSafe(dirAbs).filter((e) => !isIgnoredName(e.name)) : [];
    const sig = crypto.createHash('sha1');
    for (const e of [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const st = statSafe(path.join(dirAbs, e.name));
      sig.update(e.name + '\u0000' + (st ? (st.isDirectory() ? 'd' : 'f') + st.size + ':' + st.mtimeMs : '?') + '\u0001');
    }
    out.signature = sig.digest('hex');
    this.topicSignatures.set(topicId, out.signature);

    const registered = new Set<string>();
    for (const it of cat.items) {
      this.itemStatus.set(it.id, this.computeStatus(topicId, it));
      if (it.kind === 'file' || it.kind === 'project' || it.kind === 'folder') {
        registered.add(it.path);
        if (!opts.register) continue;
        const st = dirOk ? statSafe(path.join(dirAbs, fromPosix(it.path))) : null;
        if (!st) continue;
        let want: ResourceKind = it.kind;
        if (st.isFile()) want = 'file';
        else if (it.kind === 'file') want = looksLikeProject(path.join(dirAbs, fromPosix(it.path))) ? 'project' : 'folder';
        if (want !== it.kind) out.kindChanges.push({ id: it.id, kind: want });
      }
    }
    if (opts.register && dirOk) {
      const taken = this.resourceIds();
      for (const e of entries) {
        if (registered.has(e.name)) continue;
        const item = this.makeItem(dirAbs, e.name, taken);
        taken.add(item.id);
        out.newItems.push(item);
      }
    }
    return out;
  }

  /** 核对全部主题，返回需要登记的新资料。 */
  scanAll(opts: { register: boolean }): { topicId: string; items: ResourceItem[]; kindChanges: { id: string; kind: ResourceKind }[] }[] {
    const found: { topicId: string; items: ResourceItem[]; kindChanges: { id: string; kind: ResourceKind }[] }[] = [];
    this.topicSignatures.clear();
    const ids = [...this.catalogs.keys()].sort();
    for (const topicId of ids) {
      const res = this.scanTopic(topicId, opts);
      if (res.newItems.length || res.kindChanges.length) {
        found.push({ topicId, items: res.newItems, kindChanges: res.kindChanges });
      }
    }
    this.refreshScanSignature();
    return found;
  }

  /** 汇总各主题目录的现状，用于判断外部是否有变化。 */
  refreshScanSignature(): void {
    const sig = crypto.createHash('sha1');
    for (const id of [...this.topicSignatures.keys()].sort()) {
      sig.update(id + ':' + this.topicSignatures.get(id) + '\n');
    }
    this.scanSignature = sig.digest('hex');
  }

  /** 文件缺失时，按同名或相同内容在库内找候选位置。 */
  findCandidates(topicId: string, itemId: string): string[] {
    const loc = this.itemIndex.get(itemId);
    const node = this.nodes.get(topicId);
    if (!loc || !node || !node.folder) return [];
    const ownDir = node.folder.slice(TOPICS_DIR.length + 1);
    const base = path.posix.basename(loc.item.path).toLowerCase();
    const cached = this.fpCache.get(node.folder + '/' + loc.item.path);
    const topicsAbs = path.join(this.rootDir, TOPICS_DIR);
    const results: string[] = [];
    for (const d of listDirSafe(topicsAbs)) {
      if (!d.isDirectory() || d.name === ownDir || isTempName(d.name)) continue;
      for (const f of listDirSafe(path.join(topicsAbs, d.name))) {
        if (!f.isFile() || isIgnoredName(f.name)) continue;
        const rel = TOPICS_DIR + '/' + d.name + '/' + f.name;
        if (f.name.toLowerCase() === base) {
          results.push(rel);
        } else if (cached) {
          const st = statSafe(path.join(topicsAbs, d.name, f.name));
          if (st && fingerprintFile(path.join(topicsAbs, d.name, f.name), st) === cached.fp) results.push(rel);
        }
        if (results.length >= 20) return results;
      }
    }
    return results;
  }

  // ---------- 写盘后的回填 ----------

  /**
   * 把已落盘的 JSON 变更回填到内存模型，返回受影响的主题。
   * forward 是执行操作（取 after），backward 是撤销它（取 before）。
   */
  applyWrites(writes: FileWrite[], direction: 'forward' | 'backward' = 'forward'): string[] {
    const touched = new Set<string>();
    for (const w of writes) {
      const text = direction === 'forward' ? w.after : w.before;
      if (text === null) {
        this.raw.delete(w.path);
        this.removeDoc(w.path);
      } else {
        this.raw.set(w.path, text);
        this.putDoc(w.path, JSON.parse(text), touched);
      }
    }
    this.reindex();
    for (const topicId of touched) this.scanTopic(topicId, { register: false });
    this.refreshScanSignature();
    return [...touched];
  }

  /** 复制进来的文件落在哪个主题目录里，就重新核对那个主题。只复制文件、清单没变时也适用。 */
  scanPaths(relPaths: string[]): void {
    const touched = new Set<string>();
    for (const rel of relPaths) {
      for (const n of this.nodes.values()) {
        if (n.folder && (rel === n.folder || rel.startsWith(n.folder + '/'))) touched.add(n.id);
      }
    }
    for (const id of touched) this.scanTopic(id, { register: false });
    if (touched.size) this.refreshScanSignature();
  }

  private putDoc(rel: string, value: unknown, touched: Set<string>): void {
    if (rel === MAP_FILE) {
      this.map = value as MapDoc;
      return;
    }
    if (rel.startsWith(NODES_DIR + '/')) {
      const node = normalizeNode(value as NodeRecord);
      this.nodes.set(node.id, node);
      this.nodeFiles.set(node.id, rel);
      return;
    }
    if (rel.startsWith(TRASH_DIR + '/')) {
      const m = normalizeManifest(value as TrashManifest);
      this.trash.set(m.id, m);
      this.trashFiles.set(m.id, rel);
      return;
    }
    if (rel.endsWith('/' + CATALOG_FILE)) {
      const folder = rel.slice(0, -('/' + CATALOG_FILE).length);
      for (const n of this.nodes.values()) {
        if (n.folder === folder) {
          const cat = value as CatalogDoc;
          this.catalogs.set(n.id, { formatVersion: cat.formatVersion, topicId: cat.topicId, items: cat.items.map(normalizeItem) });
          touched.add(n.id);
          return;
        }
      }
    }
  }

  private removeDoc(rel: string): void {
    if (rel.startsWith(NODES_DIR + '/')) {
      for (const [id, file] of this.nodeFiles) {
        if (file === rel) {
          this.nodes.delete(id);
          this.nodeFiles.delete(id);
          this.catalogs.delete(id);
          this.topicSignatures.delete(id);
          this.diskBlocked.delete(id);
        }
      }
      return;
    }
    if (rel.startsWith(TRASH_DIR + '/')) {
      for (const [id, file] of this.trashFiles) {
        if (file === rel) {
          this.trash.delete(id);
          this.trashFiles.delete(id);
        }
      }
      return;
    }
    if (rel.endsWith('/' + CATALOG_FILE)) {
      const folder = rel.slice(0, -('/' + CATALOG_FILE).length);
      for (const n of this.nodes.values()) {
        if (n.folder === folder) {
          this.catalogs.set(n.id, { formatVersion: FORMAT_VERSION, topicId: n.id, items: [] });
        }
      }
    }
  }

  // ---------- 序列化 ----------

  nodeText(node: NodeRecord): string {
    return canonicalJson(serializeNode(node, this.nodeExtras.get(node.id)));
  }

  catalogText(topicId: string, cat: CatalogDoc): string {
    return canonicalJson(serializeCatalog(cat, (it) => this.itemExtras.get(it.id)));
  }

  manifestText(m: TrashManifest): string {
    return canonicalJson(serializeManifest(m, this.manifestExtras.get(m.id)));
  }

  itemText(item: ResourceItem): string {
    return canonicalJson(serializeItem(item, this.itemExtras.get(item.id)));
  }

  // ---------- 修复动作 ----------

  /** 人工指定主题目录（相对库根，须在 topics/ 下）。 */
  resolveFolder(nodeId: string, relDir: string): void {
    const node = this.nodes.get(nodeId);
    if (!node || node.storageType !== 'folder') throw new Error('不是资料主题');
    if (!isSafeRelPath(relDir) || !relDir.startsWith(TOPICS_DIR + '/') || relDir.slice(TOPICS_DIR.length + 1).includes('/')) {
      throw new Error('只能选择 topics/ 下的目录');
    }
    if (!isDirectory(this.abs(relDir))) throw new Error('所选位置不是目录');
    node.folder = relDir;
    writeFileAtomic(this.abs(this.nodePath(nodeId)), this.nodeText(node));
    this.load();
    this.applyRepairs();
  }

  /** 为目录缺失的资料主题重建空目录和空清单。 */
  createMissingFolder(nodeId: string): void {
    const node = this.nodes.get(nodeId);
    if (!node || node.storageType !== 'folder' || !node.folder) throw new Error('不是资料主题');
    if (isDirectory(this.abs(node.folder))) throw new Error('目录已存在');
    const rel = node.folder + '/' + CATALOG_FILE;
    writeFileAtomic(this.abs(rel), canonicalJson(serializeCatalog({ formatVersion: FORMAT_VERSION, topicId: nodeId, items: [] })));
    this.load();
    this.applyRepairs();
  }

  /** 回收清单丢失时补建一份，使分支仍能从回收站取回。 */
  repairTrashManifest(nodeId: string): void {
    const node = this.nodes.get(nodeId);
    if (!node || node.placement.kind !== 'trash') throw new Error('该主题不在回收站中');
    const trashId = node.placement.trashId;
    if (this.trash.has(trashId)) throw new Error('回收清单已存在');
    const manifest: TrashManifest = {
      id: trashId,
      branchRootId: nodeId,
      previousPlacement: { kind: 'free', x: 0, y: 0 },
      originalPath: this.originalPathOf(nodeId),
      removedAt: new Date().toISOString(),
    };
    writeFileAtomic(this.abs(this.manifestPath(trashId)), canonicalJson(serializeManifest(manifest)));
    this.load();
    this.applyRepairs();
  }

  // ---------- 快照 ----------

  snapshot(history: HistoryInfo): Snapshot {
    const catalogs: Record<string, CatalogDoc> = {};
    for (const [topicId, cat] of this.catalogs) catalogs[topicId] = cat;
    const itemStatus: Record<string, ItemStatus> = {};
    for (const [id, st] of this.itemStatus) itemStatus[id] = st;
    return {
      rootDir: this.rootDir,
      libraryId: this.map.libraryId,
      rootNodeId: this.map.rootNodeId,
      nodes: [...this.nodes.values()],
      catalogs,
      trash: [...this.trash.values()],
      itemStatus,
      problems: this.problems,
      history,
      revision: this.revision,
      readOnly: this.readOnly,
    };
  }
}

export function libraryReadme(rootTitle: string): string {
  return [
    '# ' + rootTitle,
    '',
    '这是一个可由 Git 交接的知识库：一个问题、理解它需要的概念，以及支撑回答的论文、代码和案例放在一起。',
    '本目录中的数据文件全部是 UTF-8 的 JSON 或 Markdown，库内路径都是相对路径，使用 / 分隔。',
    '',
    '## 目录',
    '',
    '| 路径 | 内容 |',
    '| --- | --- |',
    '| map.json | 库入口：格式版本、库 ID、总根节点 ID |',
    '| schema/ | 节点、资料清单、回收清单、库入口的 JSON Schema |',
    '| nodes/<节点ID>.json | 每个主题一份记录。父子关系以子节点的上级字段为准 |',
    '| topics/<节点ID>__<短标题>/ | 资料主题的真实目录，与导图层级无关；内含 catalog.json 和资料本体 |',
    '| trash/<回收编号>/manifest.json | 每次移入回收站的分支一份清单 |',
    '| .local/ | 本机内容（撤销历史、视图状态、缓存），不随库交接 |',
    '',
    '## 阅读顺序（人或 AI）',
    '',
    '1. 读 map.json，得到总根节点 ID。',
    '2. 读 nodes/<总根ID>.json。要找一个主题时，按 title、aliases 或 links 定位节点；上级在子节点的 placement.parentId 里。',
    '3. 资料主题再读它目录下的 catalog.json。问“有哪些资料”时，一份清单就能回答。',
    '4. 只有需要论文假设、代码行为或录像细节时，才按清单的 path 打开原文，并用 source.locator 定位。',
    '',
    '## 字段要点',
    '',
    '- placement 是主题唯一的当前位置：root（总根）、child（有 parentId 和 order）、free（自由分支，有画布坐标）、trash（在回收站，有 trashId）。',
    '- storageType 为 folder 的主题有真实目录 folder；为 text 的主题只有节点记录，笔记写在 note。',
    '- 清单条目 humanSummary 是人工摘要，空白表示尚未整理；aiSummary 是独立字段，AI 写入它不能代替人工摘要。',
    '- kind = reference 的条目用 targetResourceId 指向其他主题的原始资料，原文和人工摘要仍归原主题。',
    '- kind = external 的条目是库外资源，只登记链接，不复制文件。',
    '- fingerprint 是最近一次核对过的内容指纹；文件被替换后应提示复核。',
    '- branchColor 是一级主题的分支色序号，后代沿用；增删或移动一级主题时其他分支的颜色保持不变。缺省时按 ID 顺序分配。',
    '',
    '## 约定',
    '',
    '- 节点 ID 和资料 ID 全库唯一、长期不变。改显示名只更新节点记录，不改目录名。',
    '- 回收站采用逻辑归档：被回收的分支只改分支根的位置，资料文件留在原目录；永久删除才会清除文件。',
    '- 主题目录名被手工改动时，按 <节点ID>__ 前缀重新定位。',
    '',
  ].join('\n');
}
