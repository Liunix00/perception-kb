// 只读命令：status、search、topic get。都不写任何文件。

import { LINK_LABELS, type NodeRecord } from '../../electron/core/types';
import { readText } from '../../electron/core/fsutil';
import type { Library } from '../../electron/core/library';
import { buildIndex, searchLibrary } from '../../src/model';
import { CliError } from './errors';
import { GUIDE_FILE_NAME, parseGuide, stripListMarker } from './format';
import { interpretable, writeBlockers, type Opened } from './library';
import { inspectLock } from './receipts';
import { BATCH_SCHEMA_VERSION, CLI_CONTRACT_VERSION, CLI_VERSION } from './version';

export interface CommandResult {
  data: unknown;
  /** 交互式终端下写到标准错误的人读摘要。 */
  human: string[];
}

const CAPABILITIES = {
  readCommands: ['status', 'search', 'topic get', 'batch validate', 'batch preview', 'batch get'],
  writeCommands: ['batch apply', 'batch undo'],
  batchOperations: ['topic.create', 'resource.addFile', 'resource.addExternal', 'link.add'],
  batchSchemaVersion: BATCH_SCHEMA_VERSION,
};

const SEARCH_LIMIT = 200;

function requireInterpretable(opened: Opened): void {
  if (interpretable(opened)) return;
  throw new CliError('LIBRARY_UNHEALTHY', '库无法识别（map.json 或总根节点有问题），只能运行 status 查看诊断。', {
    libraryRoot: opened.root,
    problems: opened.lib.problems.filter((p) => p.severity === 'error'),
    nextStep: '先运行 status 查看问题，并在桌面端“库体检”中处理。',
  });
}

function branchOf(lib: Library, id: string): { kind: 'root' | 'free' | 'trash'; trashId: string | null } {
  const rootId = lib.branchRootOf(id);
  const root = rootId ? lib.nodes.get(rootId) : undefined;
  if (root?.placement.kind === 'trash') return { kind: 'trash', trashId: root.placement.trashId };
  if (root?.placement.kind === 'root') return { kind: 'root', trashId: null };
  return { kind: 'free', trashId: null };
}

export function runStatus(opened: Opened): CommandResult {
  const { lib, journal } = opened;
  const blockers = writeBlockers(opened);
  const problems = lib.problems.map((p) => ({
    id: p.id,
    severity: p.severity,
    code: p.code,
    message: p.message,
    ...(p.nodeIds?.length ? { nodeIds: p.nodeIds } : {}),
    ...(p.paths?.length ? { paths: p.paths } : {}),
    ...(p.candidates?.length ? { candidates: p.candidates } : {}),
  }));

  const unregisteredTopics: { topicId: string; title: string; count: number; paths: string[] }[] = [];
  let unregisteredTotal = 0;
  for (const [topicId, list] of lib.unregistered) {
    if (!list.length) continue;
    unregisteredTotal += list.length;
    unregisteredTopics.push({
      topicId,
      title: lib.nodes.get(topicId)?.title ?? topicId,
      count: list.length,
      paths: list.slice(0, 50).map((e) => e.path),
    });
  }

  const lock = inspectLock(opened.root);
  const data = {
    libraryRoot: opened.root,
    libraryId: lib.map.libraryId,
    rootNodeId: lib.map.rootNodeId,
    revision: lib.revision,
    formatVersion: opened.formatVersion ?? lib.map.formatVersion,
    cliContractVersion: CLI_CONTRACT_VERSION,
    cliVersion: CLI_VERSION,
    batchSchemaVersion: BATCH_SCHEMA_VERSION,
    readOnly: lib.readOnly,
    writeReady: blockers.length === 0,
    writeBlockers: blockers,
    capabilities: CAPABILITIES,
    problems,
    counts: {
      topics: lib.nodes.size,
      folderTopics: [...lib.nodes.values()].filter((n) => n.storageType === 'folder').length,
      items: lib.itemIndex.size,
      trashBlocks: lib.trash.size,
      unregistered: unregisteredTotal,
    },
    unregistered: { total: unregisteredTotal, topics: unregisteredTopics },
    pendingRepairs: lib.pendingRepairs.map((r) => r.rel),
    journal: {
      pending: journal.data.pending !== null,
      pendingDirection: journal.data.pendingDirection,
      pendingLabel: journal.data.pending?.label ?? null,
      undoCount: journal.data.undo.length,
      redoCount: journal.data.redo.length,
    },
    lock: lock ? { held: lock.held, pid: lock.pid, since: lock.since, command: lock.command, stale: lock.stale } : null,
  };

  const errorCount = problems.filter((p) => p.severity === 'error').length;
  const human = [
    `库：${data.libraryRoot}`,
    `libraryId：${data.libraryId}　revision：${data.revision}`,
    `主题 ${data.counts.topics} 个，资料 ${data.counts.items} 条，未登记 ${unregisteredTotal} 项`,
    `体检问题 ${problems.length} 个（严重 ${errorCount} 个）`,
    `可写：${data.writeReady ? '是' : '否'}${blockers.length ? '（' + blockers.map((b) => b.message).join('；') + '）' : ''}`,
  ];
  return { data, human };
}

export function runSearch(opened: Opened, query: string, includeTrash: boolean): CommandResult {
  requireInterpretable(opened);
  const index = buildIndex(opened.lib.snapshot(opened.session.history()));
  const hits = searchLibrary(index, query, includeTrash, SEARCH_LIMIT);
  const data = {
    query,
    includeTrash,
    count: hits.length,
    truncated: hits.length >= SEARCH_LIMIT,
    hits: hits.map((h) => ({
      kind: h.kind,
      id: h.kind === 'topic' ? h.nodeId : h.itemId,
      topicId: h.nodeId,
      itemId: h.itemId ?? null,
      title: h.title,
      matchedField: h.field,
      matched: h.matched,
      detail: h.detail,
      path: h.path,
      inTrash: h.inTrash,
    })),
  };
  const human = [`「${query}」命中 ${hits.length} 条${includeTrash ? '（含回收站）' : ''}`];
  for (const h of data.hits.slice(0, 20)) {
    human.push(
      `  ${h.kind === 'topic' ? '主题' : '资料'} ${h.id} ${h.title}${h.inTrash ? '（回收站）' : ''} · ${h.matchedField}：${h.matched}`,
    );
  }
  return { data, human };
}

export function runTopicGet(opened: Opened, id: string): CommandResult {
  requireInterpretable(opened);
  const { lib } = opened;
  const node = lib.nodes.get(id);
  if (!node) {
    const loc = lib.itemIndex.get(id);
    throw new CliError(
      'INVALID_ARGUMENT',
      loc ? `「${id}」是资料 ID，不是主题 ID；它属于主题 ${loc.topicId}` : `找不到主题：${id}`,
      {
        id,
        reason: loc ? 'not-a-topic' : 'topic-not-found',
        ...(loc ? { topicId: loc.topicId } : {}),
        nextStep: '用 search 查找主题 ID，再运行 topic get',
      },
    );
  }

  const chain: { id: string; title: string }[] = [];
  {
    const seen = new Set<string>();
    let cur: NodeRecord | undefined = node;
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      chain.unshift({ id: cur.id, title: cur.title });
      cur = cur.placement.kind === 'child' ? lib.nodes.get(cur.placement.parentId) : undefined;
    }
  }
  const branch = branchOf(lib, id);
  const cat = lib.catalogs.get(id);

  const children = lib.childrenOf(id).map((cid) => {
    const c = lib.nodes.get(cid) as NodeRecord;
    return {
      id: c.id,
      title: c.title,
      kind: c.kind,
      storageType: c.storageType,
      aliases: c.aliases,
      inTrash: branchOf(lib, c.id).kind === 'trash',
    };
  });

  const links = node.links.map((l) => {
    const target = lib.nodes.get(l.targetNodeId);
    const evidence = l.sourceResourceId ? lib.itemIndex.get(l.sourceResourceId) : undefined;
    return {
      type: l.type,
      label: LINK_LABELS[l.type],
      targetNodeId: l.targetNodeId,
      targetTitle: target?.title ?? null,
      targetExists: !!target,
      targetInTrash: target ? branchOf(lib, target.id).kind === 'trash' : null,
      sourceResourceId: l.sourceResourceId ?? null,
      sourceResourceTitle: evidence?.item.title ?? null,
      locator: l.locator ?? null,
      note: l.note ?? null,
    };
  });

  const items = (cat?.items ?? []).map((it) => {
    const st = lib.itemStatus.get(it.id);
    const humanSummary = typeof it.humanSummary === 'string' && it.humanSummary.trim() ? it.humanSummary : null;
    const aiSummary = typeof it.aiSummary === 'string' && it.aiSummary.trim() ? it.aiSummary : null;
    return {
      id: it.id,
      kind: it.kind,
      title: it.title,
      path: it.path,
      humanSummary,
      aiSummary,
      organized: humanSummary !== null && aiSummary !== null,
      state: humanSummary === null ? '待写人工摘要' : aiSummary === null ? '待写 AI 摘要' : '已整理',
      notes: it.notes ?? null,
      source: it.source ?? null,
      ...(it.entryPoint != null ? { entryPoint: it.entryPoint } : {}),
      ...(it.targetResourceId != null ? { targetResourceId: it.targetResourceId } : {}),
      ...(it.originTopicId != null ? { originTopicId: it.originTopicId } : {}),
      ...(it.project ? { project: it.project } : {}),
      status: {
        exists: st?.exists ?? null,
        isDirectory: st?.isDirectory ?? null,
        size: st?.size ?? null,
        mtime: st?.mtime ?? null,
        resolvedPath: st?.resolvedPath ?? null,
        origin: st?.origin ?? null,
      },
    };
  });

  const unregistered = (lib.unregistered.get(id) ?? []).map((e) => ({
    path: e.path,
    kind: e.kind,
    title: e.title,
    isDirectory: e.isDirectory,
    size: e.size ?? null,
    mtime: e.mtime ?? null,
    resolvedPath: e.resolvedPath,
  }));

  const guide = (cat?.items ?? []).find((it) => it.kind !== 'external' && it.path === GUIDE_FILE_NAME) ?? null;
  let brief: Record<string, unknown> | null = null;
  let openQuestions: Record<string, unknown> = {
    available: false,
    sectionTitle: '开放问题与下一步',
    text: null,
    entries: [],
  };
  if (guide && node.folder) {
    const abs = lib.abs(node.folder + '/' + guide.path);
    const text = readText(abs);
    const doc = text !== null ? parseGuide(text) : null;
    const uncovered = (cat?.items ?? []).filter((it) => it.id !== guide.id && !(text ?? '').includes(it.id)).map((it) => it.id);
    brief = {
      itemId: guide.id,
      title: guide.title,
      path: guide.path,
      resolvedPath: abs,
      exists: text !== null,
      text,
      lineCount: doc?.lineCount ?? null,
      sections: doc ? doc.sections.map((s) => s.name) : [],
      missingSections: doc?.missing ?? [],
      needsUpdate: text === null || uncovered.length > 0,
      uncoveredItemIds: uncovered,
    };
    const section = doc?.sections.find((s) => s.name === '开放问题与下一步') ?? null;
    openQuestions = {
      available: section !== null,
      sectionTitle: '开放问题与下一步',
      text: section?.text ?? null,
      entries: section ? section.text.split('\n').map((l) => stripListMarker(l)).filter(Boolean) : [],
    };
  }

  const data = {
    id: node.id,
    title: node.title,
    aliases: node.aliases,
    kind: node.kind,
    storageType: node.storageType,
    note: node.note,
    folder: node.folder,
    placement: node.placement,
    parentId: node.placement.kind === 'child' ? node.placement.parentId : null,
    path: chain,
    branch: branch.kind,
    inTrash: branch.kind === 'trash',
    trashId: branch.trashId,
    children,
    links,
    items,
    itemCounts: {
      total: items.length,
      organized: items.filter((i) => i.organized).length,
      missingHumanSummary: items.filter((i) => i.humanSummary === null).length,
      missing: items.filter((i) => i.status.exists === false).length,
      unregistered: unregistered.length,
    },
    unregistered,
    brief,
    openQuestions,
    revision: lib.revision,
  };

  const human = [
    `主题 ${node.id}「${node.title}」${data.inTrash ? '（在回收站）' : ''}`,
    `上级链：${chain.map((c) => c.title).join(' / ')}`,
    `子主题 ${children.length} 个，关系 ${links.length} 条，资料 ${items.length} 条，未登记 ${unregistered.length} 项`,
    ...(brief ? [`导读与结论：${brief.needsUpdate ? '待更新' : '已覆盖全部资料'}`] : []),
  ];
  return { data, human };
}
