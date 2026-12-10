// 批次的语义校验与写入计划：先检查目标，再把整批合成一笔 WMIND 操作。
// 规划只改内存模型，不写磁盘；预览令牌绑定库根、库 ID、修订、目录现状、批次内容、源文件指纹与计划。

import crypto from 'node:crypto';
import path from 'node:path';
import { CATALOG_FILE, NODES_DIR, cloneCatalog, cloneNode, type Library } from '../../electron/core/library';
import { OpError, PlanBuilder, planAddLink, planAddNode, type Plan } from '../../electron/core/plans';
import {
  LINK_LABELS,
  type CatalogDoc,
  type FileCopy,
  type FileWrite,
  type NodeRecord,
  type ResourceItem,
  type ResourceSource,
} from '../../electron/core/types';
import { exists, isIgnoredName, readText, statSafe } from '../../electron/core/fsutil';
import { isInside } from '../../electron/core/paths';
import { CliError, errorFromDiagnostics, type Diagnostic } from './errors';
import { GUIDE_FILE_NAME, guideSectionText, isGuideFileName, parseGuide, validateAiSummary, validateGuide } from './format';
import { base64urlDecode, base64urlEncode, contentHash, sha256Hex } from './hash';
import { interpretable, realPath, writeBlockers, type Opened } from './library';
import { readReceipt } from './receipts';
import { PREVIEW_TOKEN_PREFIX } from './version';
import type { Batch, Change, GuideStatus, Pointer, SourceInfo, TokenPayload } from './batch-types';
import type { ParsedBatch } from './batch-parse';

export interface PlanOutcome {
  batch: Batch;
  batchFile: string;
  batchDir: string;
  batchHash: string;
  plan: Plan;
  planHash: string;
  changes: Change[];
  warnings: Diagnostic[];
  /** 批内别名 → WMIND 分配的真实 ID。 */
  refs: Record<string, string>;
  sources: SourceInfo[];
  guideStatus: GuideStatus[];
  tokenPayload: TokenPayload;
  token: string;
}

interface TouchedTopic {
  topicId: string;
  createdByBatch: boolean;
  createdByOpIndex: number | null;
  /** 批次新增的导读正文与条目 ID。 */
  guideText: string | null;
  guideItemId: string | null;
}

/** 确定性 ID：同一 batchId 与 ref 永远得到同一个 ID，预览与应用的计划因此一致。 */
export function deterministicId(prefix: 'n' | 'r', batchId: string, op: string, ref: string): string {
  const digest = crypto
    .createHash('sha256')
    .update(`${batchId}\u0000${op}\u0000${ref}`, 'utf8')
    .digest('hex')
    .slice(0, 10);
  return `${prefix}-${digest}`;
}

function cleanSource(s: ResourceSource | undefined): ResourceSource | null {
  if (!s) return null;
  const out: ResourceSource = {};
  for (const key of ['url', 'locator', 'authors', 'version'] as const) {
    const v = s[key];
    if (typeof v === 'string' && v.trim()) out[key] = v.trim();
  }
  if (typeof s.year === 'number' && Number.isInteger(s.year)) out.year = s.year;
  return Object.keys(out).length ? out : null;
}

function sameName(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

function isInTrash(lib: Library, nodeId: string): boolean {
  const root = lib.branchRootOf(nodeId);
  if (!root) return false;
  return lib.nodes.get(root)?.placement.kind === 'trash';
}

/** 把计划里的写入落到内存模型上（不碰磁盘），让后续操作看到前序结果。 */
function simulate(lib: Library, writes: readonly FileWrite[]): void {
  for (const w of writes) {
    if (w.after === null) continue;
    const value = JSON.parse(w.after) as Record<string, unknown>;
    if (w.path.startsWith(NODES_DIR + '/')) {
      const node = value as unknown as NodeRecord;
      lib.nodes.set(node.id, node);
      lib.nodeFiles.set(node.id, w.path);
    } else if (w.path.endsWith('/' + CATALOG_FILE)) {
      const folder = w.path.slice(0, -('/' + CATALOG_FILE).length);
      for (const n of lib.nodes.values()) {
        if (n.folder !== folder) continue;
        lib.catalogs.set(n.id, value as unknown as CatalogDoc);
        break;
      }
    }
  }
  lib.reindex();
}

/** 合并多份计划：同一路径保留最早的 before 与最晚的 after，复制与目录去重。 */
export function mergePlans(plans: readonly Plan[], batch: Batch): Plan {
  const writes = new Map<string, FileWrite>();
  const copies: FileCopy[] = [];
  const seenDest = new Set<string>();
  const createdDirs: string[] = [];
  const seenDir = new Set<string>();
  const nodes: string[] = [];
  const seenNode = new Set<string>();

  for (const p of plans) {
    for (const w of p.writes) {
      const cur = writes.get(w.path);
      if (cur) cur.after = w.after;
      else writes.set(w.path, { path: w.path, before: w.before, after: w.after });
    }
    for (const c of p.copies) {
      if (seenDest.has(c.dest)) continue;
      seenDest.add(c.dest);
      copies.push({ src: c.src, dest: c.dest });
    }
    for (const d of p.createdDirs) {
      if (seenDir.has(d)) continue;
      seenDir.add(d);
      createdDirs.push(d);
    }
    for (const n of p.nodes) {
      if (seenNode.has(n)) continue;
      seenNode.add(n);
      nodes.push(n);
    }
  }

  // 清单先于节点写入：中途断电时库里不会出现「有节点、缺清单」的状态，
  // 桌面端恢复时的加载期修补（重建空清单）也就不会与待恢复的写入冲突。
  const changed = [...writes.values()].filter((w) => w.before !== w.after);
  const isCatalog = (rel: string): boolean => rel.endsWith('/' + CATALOG_FILE);

  return {
    type: 'cliBatch',
    label: `CLI 批次 ${batch.batchId}（${batch.operations.length} 项操作）`,
    writes: [...changed.filter((w) => isCatalog(w.path)), ...changed.filter((w) => !isCatalog(w.path))],
    copies,
    createdDirs,
    nodes,
    meta: { cli: true, batchId: batch.batchId, taskId: batch.taskId, libraryId: batch.libraryId },
  };
}

export function hashPlan(plan: Plan): string {
  return sha256Hex(
    JSON.stringify({
      writes: plan.writes.map((w) => [w.path, w.before, w.after]),
      copies: plan.copies.map((c) => [c.src, c.dest]),
      createdDirs: plan.createdDirs,
    }),
  );
}

export function encodeToken(payload: TokenPayload): string {
  return PREVIEW_TOKEN_PREFIX + base64urlEncode(JSON.stringify(payload));
}

export function decodeToken(token: string): TokenPayload {
  const fail = (reason: string, detail?: string): CliError =>
    new CliError('PREVIEW_MISMATCH', `预览令牌无效：${reason}`, {
      reason,
      ...(detail ? { detail } : {}),
      nextStep: '重新运行 batch preview 取得新的预览令牌',
    });
  if (typeof token !== 'string' || !token.startsWith(PREVIEW_TOKEN_PREFIX)) throw fail('格式不对');
  let payload: unknown;
  try {
    payload = JSON.parse(base64urlDecode(token.slice(PREVIEW_TOKEN_PREFIX.length)));
  } catch (err) {
    throw fail('无法解码', (err as Error).message);
  }
  if (!payload || typeof payload !== 'object') throw fail('内容不是对象');
  const p = payload as Record<string, unknown>;
  if (p.v !== 1) throw fail('令牌版本不支持');
  for (const key of ['root', 'libraryId', 'revision', 'scan', 'batchHash', 'planHash']) {
    if (typeof p[key] !== 'string') throw fail(`缺少字段 ${key}`);
  }
  if (!p.sources || typeof p.sources !== 'object') throw fail('缺少字段 sources');
  return p as unknown as TokenPayload;
}

/**
 * 校验批次并形成计划。任何错误级诊断都会抛出 CliError，且不写任何文件。
 * 校验通过时返回合并后的计划、改动清单、警告与预览令牌。
 */
export function planBatch(opened: Opened, parsed: ParsedBatch): PlanOutcome {
  const { lib } = opened;
  // 规划按当前磁盘状态进行：先重读一次，调用方即使改过内存模型也不会带进来。
  lib.load();
  lib.scanAll();
  const batch = parsed.batch;
  const diagnostics: Diagnostic[] = [];
  const warnings: Diagnostic[] = [];

  if (!interpretable(opened)) {
    throw new CliError('LIBRARY_UNHEALTHY', '库无法识别（map.json 或总根节点有问题），不能校验批次。', {
      libraryRoot: opened.root,
      problems: lib.problems.filter((p) => p.severity === 'error'),
      nextStep: '先在桌面端“库体检”中处理。',
    });
  }

  const addError = (message: string, extra: Partial<Diagnostic> = {}): void => {
    diagnostics.push({ severity: 'error', code: 'INVALID_BATCH', message, ...extra });
  };
  const addWarning = (code: string, message: string, extra: Partial<Diagnostic> = {}): void => {
    warnings.push({ severity: 'warning', code, message, ...extra });
  };

  for (const b of writeBlockers(opened)) {
    diagnostics.push({
      severity: 'error',
      code: b.errorCode,
      message: b.message,
      nextStep: b.nextStep,
      blocker: b.code,
      ...(b.paths ? { paths: b.paths } : {}),
      ...(b.problemIds ? { problemIds: b.problemIds } : {}),
      ...(b.operationId ? { operationId: b.operationId } : {}),
    });
  }

  if (batch.libraryId !== lib.map.libraryId) {
    addError(`批次 libraryId「${batch.libraryId}」与库 ID「${lib.map.libraryId}」不一致`, {
      field: 'libraryId',
      expected: lib.map.libraryId,
      actual: batch.libraryId,
      nextStep: '用 status 读取 libraryId 后更新批次',
    });
  }
  if (batch.baseRevision !== lib.revision) {
    diagnostics.push({
      severity: 'error',
      code: 'BASE_REVISION_CONFLICT',
      field: 'baseRevision',
      message: `批次 baseRevision「${batch.baseRevision}」与当前库 revision「${lib.revision}」不一致`,
      expected: lib.revision,
      actual: batch.baseRevision,
      nextStep: '重新运行 status 读取 revision 并更新批次',
    });
  }

  const existing = readReceipt(opened.root, batch.batchId);
  if (existing) {
    if (existing.batchHash !== parsed.batchHash) {
      diagnostics.push({
        severity: 'error',
        code: 'BATCH_ID_CONFLICT',
        field: 'batchId',
        message: `批次 ID「${batch.batchId}」已被另一份内容使用`,
        reason: 'content-mismatch',
        existing: { batchHash: existing.batchHash, status: existing.status },
        incoming: { batchHash: parsed.batchHash },
        nextStep: '换一个 batchId 重新发布',
      });
    } else if (existing.status === 'applied') {
      addWarning('batch-already-applied', `批次「${batch.batchId}」已经应用过；再次 apply 会返回同一份回执，不重复写入`, {
        batchId: batch.batchId,
        operationId: existing.operationId,
      });
    } else if (existing.status === 'undone') {
      addWarning('batch-already-undone', `批次「${batch.batchId}」已经撤销，不能用同一 ID 再次应用`, {
        batchId: batch.batchId,
        nextStep: '生成新的 batchId 后重新预览',
      });
    } else {
      addWarning('batch-pending', `批次「${batch.batchId}」上次写入被中断，需要先恢复`, {
        batchId: batch.batchId,
        operationId: existing.operationId,
      });
    }
  }

  const refMap = new Map<string, { id: string; kind: 'topic' | 'resource'; opIndex: number }>();
  const refsOut: Record<string, string> = {};
  const pendingDests = new Set<string>();
  const pendingUrls = new Set<string>();
  const plans: Plan[] = [];
  const changes: Change[] = [];
  const sources: SourceInfo[] = [];
  const touched = new Map<string, TouchedTopic>();

  interface At {
    opIndex: number;
    op: string;
    ref?: string;
  }

  const resolveTopic = (p: Pointer, field: string, at: At): string | null => {
    if (p.id) {
      if (lib.nodes.has(p.id)) return p.id;
      const item = lib.itemIndex.get(p.id);
      if (item) {
        addError(`指针 ${field} 指向的是资料「${item.item.title}」（${p.id}），这里需要主题 ID`, {
          ...at,
          field,
          id: p.id,
          reason: 'pointer-type-mismatch',
          topicId: item.topicId,
        });
        return null;
      }
      addError(`指针 ${field} 指向的主题不存在：${p.id}`, {
        ...at,
        field,
        id: p.id,
        reason: 'unknown-topic',
        nextStep: '用 search 或 topic get 确认主题 ID',
      });
      return null;
    }
    const ref = p.ref as string;
    const decl = refMap.get(ref);
    if (!decl) {
      addError(`指针 ${field} 引用的 ref「${ref}」没有在更早的操作里声明`, {
        ...at,
        field,
        ref,
        reason: 'unknown-ref',
        nextStep: 'ref 只能引用批次里排在它前面的操作结果',
      });
      return null;
    }
    if (decl.kind !== 'topic') {
      addError(`指针 ${field} 引用的 ref「${ref}」是资料，这里需要主题`, {
        ...at,
        field,
        ref,
        reason: 'ref-type-mismatch',
        declaredBy: decl.opIndex,
      });
      return null;
    }
    return decl.id;
  };

  const resolveResource = (p: Pointer, field: string, at: At): string | null => {
    if (p.id) {
      if (lib.itemIndex.has(p.id)) return p.id;
      if (lib.nodes.has(p.id)) {
        addError(`指针 ${field} 指向的是主题（${p.id}），这里需要资料 ID`, { ...at, field, id: p.id, reason: 'pointer-type-mismatch' });
        return null;
      }
      addError(`指针 ${field} 指向的资料不存在：${p.id}`, { ...at, field, id: p.id, reason: 'unknown-resource' });
      return null;
    }
    const ref = p.ref as string;
    const decl = refMap.get(ref);
    if (!decl) {
      addError(`指针 ${field} 引用的 ref「${ref}」没有在更早的操作里声明`, { ...at, field, ref, reason: 'unknown-ref' });
      return null;
    }
    if (decl.kind !== 'resource') {
      addError(`指针 ${field} 引用的 ref「${ref}」是主题，这里需要资料`, { ...at, field, ref, reason: 'ref-type-mismatch', declaredBy: decl.opIndex });
      return null;
    }
    return decl.id;
  };

  const resolveSource = (
    sourcePath: string,
    field: string,
    at: At,
  ): { abs: string; size: number; fingerprint: string } | null => {
    const fail = (message: string, reason: string): null => {
      addError(message, { ...at, field, path: sourcePath, reason });
      return null;
    };
    const batchDir = parsed.dir;
    const abs = path.resolve(batchDir, sourcePath);
    if (!isInside(batchDir, abs)) return fail(`sourcePath 越出批次文件所在目录：${sourcePath}`, 'outside-batch-dir');
    const segments = sourcePath.split(/[\\/]+/).filter((s) => s !== '' && s !== '.');
    let cur = batchDir;
    for (const seg of segments) {
      cur = path.join(cur, seg);
      const st = statSafe(cur);
      if (!st) return fail(`源文件不存在：${sourcePath}`, 'source-missing');
      if (st.isSymbolicLink()) return fail(`sourcePath 不允许经过符号链接或目录联接：${seg}`, 'symlink');
    }
    const st = statSafe(abs);
    if (!st || !st.isFile()) return fail(`源路径不是文件：${sourcePath}`, 'not-a-file');
    const real = realPath(abs);
    if (!isInside(realPath(batchDir), real)) return fail(`源文件的真实路径离开了批次目录：${sourcePath}`, 'outside-batch-dir');
    if (isInside(realPath(lib.rootDir), real)) return fail(`源文件位于库内，不能作为导入来源：${sourcePath}`, 'inside-library');
    const name = path.basename(abs);
    if (isIgnoredName(name)) return fail(`不能导入清单或系统文件：${name}`, 'ignored-name');
    return { abs, size: st.size, fingerprint: contentHash(abs, st) };
  };

  const touch = (topicId: string, createdByBatch: boolean, createdByOpIndex: number | null): TouchedTopic => {
    const cur = touched.get(topicId);
    if (cur) return cur;
    const fresh: TouchedTopic = { topicId, createdByBatch, createdByOpIndex, guideText: null, guideItemId: null };
    touched.set(topicId, fresh);
    return fresh;
  };

  for (let i = 0; i < batch.operations.length; i += 1) {
    const op = batch.operations[i];
    const at: At = { opIndex: i, op: op.op, ...('ref' in op ? { ref: op.ref } : {}) };
    const mark = diagnostics.length;
    const failed = (): boolean => diagnostics.length > mark;
    const reject = (message: string, extra: Partial<Diagnostic> = {}): void => {
      addError(message, { ...at, ...extra });
    };

    if (op.op === 'topic.create') {
      const parentId = resolveTopic(op.parent, `operations[${i}].parent`, at);
      if (!parentId) continue;
      const parent = lib.nodes.get(parentId) as NodeRecord;
      if (parent.placement.kind === 'trash') {
        reject(`上级主题「${parent.title}」在回收站中，不能在它下面新增`, {
          field: `operations[${i}].parent`,
          id: parentId,
          reason: 'target-in-trash',
        });
        continue;
      }
      const id = deterministicId('n', batch.batchId, op.op, op.ref);
      if (lib.nodes.has(id)) {
        reject(`计划分配的节点 ID 已存在：${id}`, { reason: 'id-collision', id });
        continue;
      }

      const candidates: { id: string; title: string; relation: 'sibling' | 'elsewhere' }[] = [];
      for (const n of lib.nodes.values()) {
        if (!sameName(n.title, op.title) && !n.aliases.some((a) => sameName(a, op.title))) continue;
        const sibling = n.placement.kind === 'child' && n.placement.parentId === parentId;
        candidates.push({ id: n.id, title: n.title, relation: sibling ? 'sibling' : 'elsewhere' });
      }
      if (candidates.length) {
        addWarning('name-conflict', `已有同名或同别名的主题：${candidates.map((c) => c.title).join('、')}`, {
          ...at,
          candidates: candidates.slice(0, 10),
          nextStep: '确认是否复用已有主题，而不是新建同名主题',
        });
      }

      let plan: Plan;
      try {
        plan = planAddNode(lib, { parentId, title: op.title, storageType: op.storageType, kind: op.kind, id });
      } catch (err) {
        if (err instanceof OpError) {
          reject(err.message, { reason: 'plan-rejected' });
          continue;
        }
        throw err;
      }
      plans.push(plan);
      simulate(lib, plan.writes);

      if (op.aliases && op.aliases.length) {
        const patched = cloneNode(lib.nodes.get(id) as NodeRecord);
        patched.aliases = [...new Set(op.aliases.map((a) => a.trim()).filter(Boolean))];
        const b = new PlanBuilder(lib);
        b.saveNode(patched);
        const aliasPlan = b.build('updateNode', `设置「${patched.title}」的别名`);
        if (aliasPlan) {
          plans.push(aliasPlan);
          simulate(lib, aliasPlan.writes);
        }
      }

      const created = lib.nodes.get(id) as NodeRecord;
      refMap.set(op.ref, { id, kind: 'topic', opIndex: i });
      refsOut[op.ref] = id;
      changes.push({
        opIndex: i,
        op: 'topic.create',
        action: 'create-topic',
        ref: op.ref,
        nodeId: id,
        parentId,
        parentTitle: parent.title,
        title: created.title,
        kind: created.kind,
        storageType: created.storageType,
        folder: created.folder,
        createsDirectory: created.storageType === 'folder',
        aliases: created.aliases,
      });
      if (created.storageType === 'folder') touch(id, true, i);
      continue;
    }

    if (op.op === 'resource.addFile' || op.op === 'resource.addExternal') {
      const isFile = op.op === 'resource.addFile';
      const topicId = resolveTopic(op.topic, `operations[${i}].topic`, at);
      if (!topicId) continue;
      const node = lib.nodes.get(topicId) as NodeRecord;
      if (node.placement.kind === 'trash') {
        reject(`主题「${node.title}」在回收站中，不能给它添加资料`, {
          field: `operations[${i}].topic`,
          id: topicId,
          reason: 'target-in-trash',
        });
        continue;
      }
      if (node.storageType !== 'folder' || !node.folder) {
        reject(`主题「${node.title}」不是资料主题（storageType 为 text），不能添加资料`, {
          field: `operations[${i}].topic`,
          id: topicId,
          reason: 'not-resource-topic',
        });
        continue;
      }
      const cat = lib.catalogs.get(topicId);
      if (!cat) {
        reject(`主题「${node.title}」没有资料清单`, { id: topicId, reason: 'catalog-missing' });
        continue;
      }

      let src: { abs: string; size: number; fingerprint: string } | null = null;
      let destRel = '';
      let destName = '';
      let isGuide = false;
      let guideText: string | null = null;
      if (isFile) {
        src = resolveSource(op.sourcePath, `operations[${i}].sourcePath`, at);
        if (!src) continue;
        destName = path.basename(src.abs);
        destRel = node.folder + '/' + destName;
        isGuide = isGuideFileName(destName);
        const existingItem = cat.items.find(
          (it) => (it.kind === 'file' || it.kind === 'project' || it.kind === 'folder') && it.path === destName,
        );
        if (exists(lib.abs(destRel)) || pendingDests.has(destRel)) {
          reject(`目标位置已有同名文件，不能覆盖：${destRel}`, {
            field: `operations[${i}].sourcePath`,
            path: destRel,
            reason: 'dest-exists',
            ...(existingItem ? { existingItemId: existingItem.id } : {}),
            nextStep: '改名源文件，或改为引用已有资料',
          });
          continue;
        }
        if (isGuide) {
          guideText = readText(src.abs) ?? '';
          const check = validateGuide(guideText, op.title);
          for (const e of check.errors) reject(e.message, { field: `operations[${i}].${e.field}`, reason: e.code });
          for (const w of check.warnings) addWarning(w.code, w.message, { ...at, field: `operations[${i}].${w.field}` });
        }
      }

      let aiSummary: string | null = null;
      if (op.aiSummary !== undefined) {
        const check = validateAiSummary(op.aiSummary);
        for (const e of check.errors) reject(e.message, { field: `operations[${i}].aiSummary`, reason: e.code });
        for (const w of check.warnings) addWarning(w.code, w.message, { ...at, field: `operations[${i}].aiSummary` });
        if (!check.errors.length) aiSummary = op.aiSummary.trim();
      } else if (!isGuide) {
        reject('aiSummary 必填（只有 00-导读与结论.md 豁免）', { field: `operations[${i}].aiSummary`, reason: 'summary-required' });
      }
      if (failed()) continue;

      const itemId = deterministicId('r', batch.batchId, op.op, op.ref);
      if (lib.itemIndex.has(itemId)) {
        reject(`计划分配的资料 ID 已存在：${itemId}`, { reason: 'id-collision', id: itemId });
        continue;
      }

      const item: ResourceItem = {
        id: itemId,
        kind: isFile ? 'file' : 'external',
        title: op.title,
        path: isFile ? destName : op.url,
        humanSummary: null,
        aiSummary,
        notes: null,
      };
      const source = cleanSource(op.source);
      if (source) item.source = source;

      if (isFile) {
        const dupes: string[] = [];
        for (const it of cat.items) {
          if (it.kind !== 'file' && it.kind !== 'project' && it.kind !== 'folder') continue;
          const st = lib.itemStatus.get(it.id);
          if (!st || !st.exists || st.isDirectory || st.size !== (src as { size: number }).size) continue;
          const abs = lib.abs(node.folder + '/' + it.path);
          const ist = statSafe(abs);
          if (!ist) continue;
          if (contentHash(abs, ist) === (src as { fingerprint: string }).fingerprint) dupes.push(it.id);
          if (dupes.length >= 10) break;
        }
        if (dupes.length) {
          addWarning('duplicate-file', `主题「${node.title}」里已有内容相同的资料（${dupes.join('、')}）`, {
            ...at,
            itemIds: dupes,
            nextStep: '确认是否重复导入；如需保留两份请改名区分',
          });
        }
      } else {
        const dupUrls: { itemId: string; topicId: string; title: string }[] = [];
        for (const [tid, loc] of lib.itemIndex) {
          if (loc.item.kind !== 'external' || loc.item.path !== op.url) continue;
          dupUrls.push({ itemId: loc.item.id, topicId: tid, title: loc.item.title });
        }
        const urlKey = topicId + '\u0000' + op.url;
        if (dupUrls.length || pendingUrls.has(urlKey)) {
          addWarning('duplicate-url', `库内已有相同链接的资料：${op.url}`, {
            ...at,
            candidates: dupUrls.slice(0, 10),
            nextStep: '确认是否重复登记；如需保留请在导读中说明',
          });
        }
        pendingUrls.add(urlKey);
      }

      const next = cloneCatalog(cat);
      next.items.push(item);
      const b = new PlanBuilder(lib);
      if (isFile) b.copy((src as { abs: string }).abs, destRel);
      b.saveCatalog(topicId, next);
      const plan = b.build(
        isFile ? 'addFile' : 'addExternal',
        `${isFile ? '导入资料' : '登记外部资源'}「${item.title}」到「${node.title}」`,
        { topicId, itemId },
      );
      if (!plan) {
        reject('这项操作没有产生任何改动', { reason: 'no-change' });
        continue;
      }
      plans.push(plan);
      simulate(lib, plan.writes);

      refMap.set(op.ref, { id: itemId, kind: 'resource', opIndex: i });
      refsOut[op.ref] = itemId;
      const entry = touch(topicId, false, null);
      if (isFile) {
        pendingDests.add(destRel);
        sources.push({ sourcePath: op.sourcePath, resolved: (src as { abs: string }).abs, size: (src as { size: number }).size, fingerprint: (src as { fingerprint: string }).fingerprint });
        if (isGuide) {
          entry.guideText = guideText;
          entry.guideItemId = itemId;
        }
        changes.push({
          opIndex: i,
          op: 'resource.addFile',
          action: 'add-file',
          ref: op.ref,
          itemId,
          topicId,
          topicTitle: node.title,
          sourcePath: op.sourcePath,
          sourceResolved: (src as { abs: string }).abs,
          destPath: destRel,
          destName,
          title: item.title,
          bytes: (src as { size: number }).size,
          fingerprint: (src as { fingerprint: string }).fingerprint,
          isGuide,
          hasAiSummary: aiSummary !== null,
          humanSummary: null,
        });
      } else {
        changes.push({
          opIndex: i,
          op: 'resource.addExternal',
          action: 'add-external',
          ref: op.ref,
          itemId,
          topicId,
          topicTitle: node.title,
          url: op.url,
          title: item.title,
          hasAiSummary: aiSummary !== null,
          humanSummary: null,
        });
      }
      continue;
    }

    // link.add
    const fromId = resolveTopic(op.from, `operations[${i}].from`, at);
    const toId = resolveTopic(op.to, `operations[${i}].to`, at);
    if (!fromId || !toId) continue;
    const from = lib.nodes.get(fromId) as NodeRecord;
    const to = lib.nodes.get(toId) as NodeRecord;
    if (from.placement.kind === 'trash' || to.placement.kind === 'trash') {
      reject(`关系两端不能在回收站中：「${from.title}」→「${to.title}」`, { reason: 'target-in-trash', fromId, toId });
      continue;
    }
    if (fromId === toId) {
      reject('不能关联到自己', { reason: 'self-link', id: fromId });
      continue;
    }
    let evidenceId: string | null = null;
    if (op.evidence) {
      const resolved = resolveResource(op.evidence, `operations[${i}].evidence`, at);
      if (!resolved) continue;
      const loc = lib.itemIndex.get(resolved);
      if (!loc) {
        reject(`依据的资料不存在：${resolved}`, { reason: 'unknown-resource', id: resolved });
        continue;
      }
      if (isInTrash(lib, loc.topicId)) {
        reject(`依据资料「${loc.item.title}」所属主题在回收站中`, { reason: 'target-in-trash', id: resolved, topicId: loc.topicId });
        continue;
      }
      evidenceId = resolved;
    }
    const existingLink = from.links.find((l) => l.type === op.type && l.targetNodeId === toId);
    if (existingLink) {
      reject(`「${from.title}」已经有到「${to.title}」的 ${LINK_LABELS[op.type]} 关系`, {
        reason: 'link-exists',
        fromId,
        toId,
        type: op.type,
        existing: { sourceResourceId: existingLink.sourceResourceId ?? null, locator: existingLink.locator ?? null },
        nextStep: '复用已有关系，或改用别的关系类型',
      });
      continue;
    }

    let plan: Plan;
    try {
      plan = planAddLink(lib, fromId, {
        type: op.type,
        targetNodeId: toId,
        sourceResourceId: evidenceId,
        locator: op.locator ?? null,
        note: op.note ?? null,
      });
    } catch (err) {
      if (err instanceof OpError) {
        reject(err.message, { reason: 'plan-rejected' });
        continue;
      }
      throw err;
    }
    plans.push(plan);
    simulate(lib, plan.writes);
    changes.push({
      opIndex: i,
      op: 'link.add',
      action: 'add-link',
      fromId,
      fromTitle: from.title,
      toId,
      toTitle: to.title,
      type: op.type,
      label: LINK_LABELS[op.type],
      direction: `${from.title} → ${to.title}`,
      evidenceResourceId: evidenceId,
      evidenceTitle: evidenceId ? (lib.itemIndex.get(evidenceId)?.item.title ?? null) : null,
      locator: op.locator ?? null,
      note: op.note ?? null,
    });
  }

  // 每个被改动的资料主题必须恰好一份导读与结论
  const guideStatus: GuideStatus[] = [];
  for (const t of touched.values()) {
    const node = lib.nodes.get(t.topicId);
    if (!node || node.storageType !== 'folder' || !node.folder) continue;
    const cat = lib.catalogs.get(t.topicId);
    if (!cat) continue;
    const at: Partial<Diagnostic> = { topicId: t.topicId, ...(t.createdByOpIndex !== null ? { opIndex: t.createdByOpIndex } : {}) };
    const guides = cat.items.filter((it) => it.kind !== 'external' && it.path === GUIDE_FILE_NAME);
    if (guides.length === 0) {
      addError(`资料主题「${node.title}」缺少 ${GUIDE_FILE_NAME}：每个资料主题必须恰好有一份导读与结论`, {
        ...at,
        reason: 'guide-missing',
        nextStep: `为该主题添加一份 ${GUIDE_FILE_NAME}`,
      });
      continue;
    }
    if (guides.length > 1) {
      addError(`资料主题「${node.title}」有 ${guides.length} 份导读与结论，必须恰好一份`, {
        ...at,
        reason: 'guide-duplicate',
        itemIds: guides.map((g) => g.id),
      });
      continue;
    }
    const guide = guides[0];
    const fromBatch = t.guideItemId === guide.id && t.guideText !== null;
    const text = fromBatch ? (t.guideText as string) : (readText(lib.abs(node.folder + '/' + guide.path)) ?? '');
    const uncovered = cat.items.filter((it) => it.id !== guide.id && !text.includes(it.id)).map((it) => it.id);
    guideStatus.push({
      topicId: t.topicId,
      topicTitle: node.title,
      guideItemId: guide.id,
      source: fromBatch ? 'batch' : 'library',
      needsUpdate: uncovered.length > 0,
      uncoveredItemIds: uncovered,
    });
    if (uncovered.length) {
      addWarning('guide-needs-update', `「${node.title}」的导读与结论没有覆盖 ${uncovered.length} 份资料：${uncovered.join('、')}`, {
        ...at,
        itemIds: uncovered,
        nextStep: '在导读的来源清单里补上这些资料 ID，然后重新预览',
      });
    }
    const doc = parseGuide(text);
    const gen = guideSectionText(doc, '生成信息');
    if (gen !== null && !gen.includes(batch.batchId)) {
      addWarning('guide-generation-info', `「${node.title}」的导读「生成信息」里没有批次 ID「${batch.batchId}」`, {
        ...at,
        nextStep: '在生成信息一节写明批次 ID、目标库 ID 与 revision',
      });
    }
  }

  if (diagnostics.length) {
    throw errorFromDiagnostics(diagnostics, warnings, {
      batchId: batch.batchId,
      file: parsed.file,
      libraryRoot: opened.root,
      revision: lib.revision,
    });
  }

  const plan = mergePlans(plans, batch);
  plan.result = { batchId: batch.batchId, refs: refsOut };
  if (!plan.writes.length && !plan.copies.length) {
    throw errorFromDiagnostics(
      [{ severity: 'error', code: 'INVALID_BATCH', message: '批次没有产生任何改动', reason: 'no-change' }],
      warnings,
      { batchId: batch.batchId, file: parsed.file },
    );
  }
  const planHash = hashPlan(plan);
  const tokenPayload: TokenPayload = {
    v: 1,
    root: opened.root,
    libraryId: lib.map.libraryId,
    revision: lib.revision,
    scan: lib.scanSignature,
    batchHash: parsed.batchHash,
    planHash,
    sources: Object.fromEntries(sources.map((s) => [s.sourcePath, s.fingerprint])),
  };
  return {
    batch,
    batchFile: parsed.file,
    batchDir: parsed.dir,
    batchHash: parsed.batchHash,
    plan,
    planHash,
    changes,
    warnings,
    refs: refsOut,
    sources,
    guideStatus,
    tokenPayload,
    token: encodeToken(tokenPayload),
  };
}
