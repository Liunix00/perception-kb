
// 整库快照的派生索引与纯查询函数。界面层只读，不直接改节点。

import { effectiveBranchColors } from '../electron/core/colors';
import type { NodeRecord, Placement, Problem, Snapshot } from './types';

export type BranchKind = 'root' | 'free' | 'trash';

export interface BranchInfo {
  kind: BranchKind;
  trashId?: string;
}

export interface TopicItems {
  total: number;
  missingSummary: number;
  issues: number;
  /** 目录里尚未登记的条目数。 */
  unregistered: number;
}

export interface NodeIndex {
  snapshot: Snapshot;
  byId: Map<string, NodeRecord>;
  /** 上级 → 有序的子节点 ID。 */
  children: Map<string, string[]>;
  /** 子节点 → 上级（上级缺失或成环的节点没有记录）。 */
  parent: Map<string, string>;
  /** 节点所在分支的根类型（沿主上级链走到 root / free / trash）。 */
  branch: Map<string, BranchInfo>;
  /** 全库层级：总根为 0。自由分支与回收站中的节点没有层级。 */
  level: Map<string, number>;
  /** 分支配色序号；-1 表示中性色。 */
  colorIndex: Map<string, number>;
  freeRoots: string[];
  problemsByNode: Map<string, Problem[]>;
  /** 全部后代数量（与折叠状态无关）。 */
  descendants: Map<string, number>;
  topicItems: Map<string, TopicItems>;
  /** 资料 ID → 所属主题 ID。 */
  itemOwner: Map<string, string>;
}

function orderCompare(byId: Map<string, NodeRecord>) {
  return (a: string, b: string): number => {
    const pa = byId.get(a)?.placement;
    const pb = byId.get(b)?.placement;
    const oa = pa && pa.kind === 'child' ? pa.order : 0;
    const ob = pb && pb.kind === 'child' ? pb.order : 0;
    return oa !== ob ? oa - ob : a < b ? -1 : a > b ? 1 : 0;
  };
}

export function buildIndex(snapshot: Snapshot): NodeIndex {
  const byId = new Map<string, NodeRecord>();
  for (const n of snapshot.nodes) byId.set(n.id, n);

  const children = new Map<string, string[]>();
  const parent = new Map<string, string>();
  for (const n of snapshot.nodes) {
    if (n.placement.kind !== 'child') continue;
    const p = n.placement.parentId;
    if (!byId.has(p)) continue;
    parent.set(n.id, p);
    const list = children.get(p);
    if (list) list.push(n.id);
    else children.set(p, [n.id]);
  }
  const cmp = orderCompare(byId);
  for (const list of children.values()) list.sort(cmp);

  // 分支根类型：带缓存地沿上级链向上找。
  const branch = new Map<string, BranchInfo>();
  const resolveBranch = (id: string): BranchInfo => {
    const hit = branch.get(id);
    if (hit) return hit;
    const chain: string[] = [];
    const seen = new Set<string>();
    let cur: string | undefined = id;
    let info: BranchInfo | null = null;
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      chain.push(cur);
      const cached = branch.get(cur);
      if (cached) {
        info = cached;
        break;
      }
      const pl: Placement | undefined = byId.get(cur)?.placement;
      if (!pl || pl.kind === 'root') {
        info = { kind: 'root' };
        break;
      }
      if (pl.kind === 'free') {
        info = { kind: 'free' };
        break;
      }
      if (pl.kind === 'trash') {
        info = { kind: 'trash', trashId: pl.trashId };
        break;
      }
      cur = pl.parentId;
    }
    if (!info) info = { kind: 'free' };
    for (const c of chain) branch.set(c, info);
    return info;
  };
  for (const n of snapshot.nodes) resolveBranch(n.id);

  // 层级与配色：一级主题用记录里的分支色（缺省或冲突时按 ID 顺序补位），增删移动一级主题不会改变其他分支的颜色。
  const level = new Map<string, number>();
  const colorIndex = new Map<string, number>();
  const rootKids = [...(children.get(snapshot.rootNodeId) ?? [])].sort();
  const kidIndex = effectiveBranchColors(rootKids, (id) => byId.get(id)?.branchColor);
  for (const n of snapshot.nodes) {
    if (branch.get(n.id)?.kind !== 'root') {
      colorIndex.set(n.id, -1);
      continue;
    }
    // 沿主上级链数到总根的边数：总根 0，一级主题 1，依此类推。
    let depth = 0;
    let idx = -1;
    let cur: string | undefined = n.id;
    const seen = new Set<string>();
    while (cur && !seen.has(cur) && cur !== snapshot.rootNodeId) {
      seen.add(cur);
      const k = kidIndex.get(cur);
      if (k !== undefined) idx = k;
      const p = parent.get(cur);
      if (!p) break;
      cur = p;
      depth++;
    }
    level.set(n.id, depth);
    colorIndex.set(n.id, idx);
  }

  const freeRoots = snapshot.nodes
    .filter((n) => n.placement.kind === 'free')
    .sort((a, b) => (a.title < b.title ? -1 : a.title > b.title ? 1 : a.id < b.id ? -1 : 1))
    .map((n) => n.id);

  const problemsByNode = new Map<string, Problem[]>();
  for (const p of snapshot.problems) {
    for (const id of p.nodeIds ?? []) {
      const list = problemsByNode.get(id);
      if (list) list.push(p);
      else problemsByNode.set(id, [p]);
    }
  }

  const descendants = new Map<string, number>();
  const countDesc = (id: string, stack: Set<string>): number => {
    const hit = descendants.get(id);
    if (hit !== undefined) return hit;
    if (stack.has(id)) return 0;
    stack.add(id);
    let total = 0;
    for (const k of children.get(id) ?? []) total += 1 + countDesc(k, stack);
    stack.delete(id);
    descendants.set(id, total);
    return total;
  };
  for (const n of snapshot.nodes) countDesc(n.id, new Set());

  const topicItems = new Map<string, TopicItems>();
  const itemOwner = new Map<string, string>();
  for (const [topicId, cat] of Object.entries(snapshot.catalogs)) {
    let missingSummary = 0;
    let issues = 0;
    for (const it of cat.items) {
      if (!itemOwner.has(it.id)) itemOwner.set(it.id, topicId);
      if (!it.humanSummary || !it.humanSummary.trim()) missingSummary++;
      const st = snapshot.itemStatus[it.id];
      if (st && !st.exists) issues++;
    }
    topicItems.set(topicId, {
      total: cat.items.length,
      missingSummary,
      issues,
      unregistered: snapshot.unregistered[topicId]?.length ?? 0,
    });
  }

  return { snapshot, byId, children, parent, branch, level, colorIndex, freeRoots, problemsByNode, descendants, topicItems, itemOwner };
}

/** 从分支根到该节点（含）的 ID 链。 */
export function chainOf(index: NodeIndex, id: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  let cur: string | undefined = id;
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    out.push(cur);
    cur = index.parent.get(cur);
  }
  return out.reverse();
}

/** 严格祖先，从近到远。 */
export function ancestorsOf(index: NodeIndex, id: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>([id]);
  let cur = index.parent.get(id);
  while (cur && !seen.has(cur)) {
    seen.add(cur);
    out.push(cur);
    cur = index.parent.get(cur);
  }
  return out;
}

/** id 是否等于 ancestorId，或位于它的子树内。 */
export function isWithin(index: NodeIndex, id: string, ancestorId: string): boolean {
  const seen = new Set<string>();
  let cur: string | undefined = id;
  while (cur && !seen.has(cur)) {
    if (cur === ancestorId) return true;
    seen.add(cur);
    cur = index.parent.get(cur);
  }
  return false;
}

/** id 的全部后代（含成环保护）。 */
export function subtreeOf(index: NodeIndex, id: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>([id]);
  const stack = [...(index.children.get(id) ?? [])];
  while (stack.length) {
    const cur = stack.pop() as string;
    if (seen.has(cur)) continue;
    seen.add(cur);
    out.push(cur);
    for (const k of index.children.get(cur) ?? []) stack.push(k);
  }
  return out;
}

/** 聚焦时默认只展开附近一至两层：视图深度 ≥ 2 且有下级的主题默认折叠。 */
export function defaultCollapsed(index: NodeIndex, focusId: string): string[] {
  const out: string[] = [];
  const walk = (id: string, depth: number): void => {
    const kids = index.children.get(id) ?? [];
    if (!kids.length) return;
    if (depth >= 2) out.push(id);
    for (const k of kids) walk(k, depth + 1);
  };
  for (const k of index.children.get(focusId) ?? []) walk(k, 1);
  return out;
}

export interface SearchHit {
  kind: 'topic' | 'item';
  nodeId: string;
  title: string;
  /** 命中的字段说明，如“别名：Zhang calibration”。 */
  detail: string;
  path: string[];
  itemId?: string;
  inTrash: boolean;
  /** 命中的是哪个字段。 */
  field: 'title' | 'alias' | 'itemTitle' | 'itemPath' | 'humanSummary' | 'notes';
  /** 命中处的原文：别名本身、资料路径，或摘要与备注里的片段。 */
  matched: string;
}

function snippet(text: string, lowerQuery: string): string {
  const i = text.toLowerCase().indexOf(lowerQuery);
  const from = Math.max(0, i - 18);
  const cut = text.slice(from, from + 60).replace(/\s+/g, ' ').trim();
  return (from > 0 ? '…' : '') + cut + (from + 60 < text.length ? '…' : '');
}

/** 常规搜索面向仍在使用的主题；回收站内容只在 includeTrash 为真时出现。 */
export function searchLibrary(index: NodeIndex, query: string, includeTrash: boolean, limit = 80): SearchHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const hits: SearchHit[] = [];
  const pathOf = (id: string): string[] => chainOf(index, id).map((n) => index.byId.get(n)?.title ?? n);

  for (const n of index.snapshot.nodes) {
    const inTrash = index.branch.get(n.id)?.kind === 'trash';
    if (inTrash && !includeTrash) continue;
    if (n.title.toLowerCase().includes(q)) {
      hits.push({ kind: 'topic', nodeId: n.id, title: n.title, detail: n.kind || '', path: pathOf(n.id), inTrash, field: 'title', matched: n.title });
    }
    for (const a of n.aliases) {
      if (a.toLowerCase().includes(q)) {
        hits.push({ kind: 'topic', nodeId: n.id, title: n.title, detail: '别名：' + a, path: pathOf(n.id), inTrash, field: 'alias', matched: a });
      }
    }
  }

  for (const [topicId, cat] of Object.entries(index.snapshot.catalogs)) {
    if (!index.byId.has(topicId)) continue;
    const inTrash = index.branch.get(topicId)?.kind === 'trash';
    if (inTrash && !includeTrash) continue;
    for (const it of cat.items) {
      let detail = '';
      let field: SearchHit['field'] = 'itemTitle';
      let matched = '';
      if (it.title.toLowerCase().includes(q)) {
        detail = it.path;
        field = 'itemTitle';
        matched = it.title;
      } else if (it.path.toLowerCase().includes(q)) {
        detail = it.path;
        field = 'itemPath';
        matched = it.path;
      } else if ((it.humanSummary ?? '').toLowerCase().includes(q)) {
        matched = snippet(it.humanSummary as string, q);
        detail = '摘要：' + matched;
        field = 'humanSummary';
      } else if ((it.notes ?? '').toLowerCase().includes(q)) {
        matched = snippet(it.notes as string, q);
        detail = '备注：' + matched;
        field = 'notes';
      } else continue;
      hits.push({ kind: 'item', nodeId: topicId, title: it.title, detail, path: pathOf(topicId), itemId: it.id, inTrash, field, matched });
    }
  }

  hits.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'topic' ? -1 : 1;
    if (a.inTrash !== b.inTrash) return a.inTrash ? 1 : -1;
    if (a.path.length !== b.path.length) return a.path.length - b.path.length;
    return a.title < b.title ? -1 : a.title > b.title ? 1 : 0;
  });
  return hits.slice(0, limit);
}
