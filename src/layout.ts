
// 导图布局：纯函数。给定整库索引、焦点与折叠集合，算出每个可见主题的位置。
// 视图坐标以焦点中心为原点；自由分支按“世界坐标 − origin”放入视图，
// 世界坐标以总根中心为原点、按默认总览布局计算，因此自由分支的位置不随焦点变化。

import type { NodeIndex } from './model';
import type { NodeRecord } from './types';

export type Side = 'left' | 'right' | 'center';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 尚未确认的新建主题：只占位，不落盘。 */
export interface DraftSpec {
  parentId: string;
  afterId: string | null;
  storageType: 'folder' | 'text';
}

export const DRAFT_ID = '__draft__';

export const H_GAP = 60;
export const V_GAP = 14;
export const ROOT_V_GAP = 26;
export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 2.5;

export const FONT_FAMILY =
  '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';

export interface PlacedNode {
  id: string;
  /** 主题框。 */
  box: Rect;
  /** 整棵可见子树的包围盒（用于插入线与落点判定）。 */
  block: Rect;
  depth: number;
  side: Side;
  /** 视图中的上级；焦点与自由分支根为 null。 */
  parentId: string | null;
  lines: string[];
  fontSize: number;
  lineHeight: number;
  padX: number;
  iconSize: number;
  iconGap: number;
  storageType: 'folder' | 'text';
  /** 折叠时隐藏的后代数。 */
  hidden: number;
  isDraft: boolean;
  isFreeRoot: boolean;
}

export interface Edge {
  key: string;
  from: string;
  to: string;
  side: Side;
  depth: number;
  d: string;
}

export interface SiblingGroup {
  parentId: string;
  side: Side;
  gap: number;
  blocks: { id: string; top: number; bottom: number; left: number; right: number }[];
  x1: number;
  x2: number;
}

export interface Layout {
  focusId: string;
  /** 视图原点（焦点中心）在世界坐标中的位置。 */
  origin: { x: number; y: number };
  nodes: PlacedNode[];
  byId: Map<string, PlacedNode>;
  edges: Edge[];
  groups: SiblingGroup[];
  bounds: Rect;
  /** 焦点上方的“上一级”入口；焦点是总根时为 null。 */
  stub: { id: string; title: string; label: string; box: Rect } | null;
}

export interface LayoutOptions {
  focusId: string;
  collapsed: Iterable<string>;
  draft?: DraftSpec | null;
  /** 是否放入自由分支（规范世界布局不含）。 */
  free?: boolean;
  origin?: { x: number; y: number };
}

// ---------- 文字测量与换行 ----------

interface DepthStyle {
  font: string;
  size: number;
  line: number;
  padX: number;
  padY: number;
  maxText: number;
  icon: number;
  iconGap: number;
}

const DEPTH_STYLES: DepthStyle[] = [
  { font: '700 22px', size: 22, line: 30, padX: 22, padY: 13, maxText: 380, icon: 22, iconGap: 9 },
  { font: '600 16px', size: 16, line: 22, padX: 14, padY: 9, maxText: 230, icon: 18, iconGap: 6 },
  { font: '500 14px', size: 14, line: 20, padX: 12, padY: 8, maxText: 220, icon: 16, iconGap: 6 },
  { font: '400 13px', size: 13, line: 19, padX: 11, padY: 7, maxText: 210, icon: 15, iconGap: 5 },
];

interface NodeSize {
  w: number;
  h: number;
  lines: string[];
  style: DepthStyle;
}

let measureCtx: CanvasRenderingContext2D | null | undefined;

function ctx2d(): CanvasRenderingContext2D | null {
  if (measureCtx === undefined) {
    measureCtx = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d');
  }
  return measureCtx;
}

/** 文字宽度。界面里与 SVG 文本使用同一套字体；无画布时（单元测试）按字数估算。 */
export function measureText(text: string, font: string): number {
  const ctx = ctx2d();
  if (!ctx) {
    const size = Number(/(\d+(?:\.\d+)?)px/.exec(font)?.[1] ?? 14);
    let w = 0;
    for (const ch of text) w += ch.charCodeAt(0) > 0x2e7f ? size : size * 0.56;
    return w;
  }
  ctx.font = font + ' ' + FONT_FAMILY;
  return ctx.measureText(text).width;
}

const CJK = '\\u2E80-\\u9FFF\\uF900-\\uFAFF\\uFF00-\\uFFEF';
const TOKEN_RE = new RegExp('[' + CJK + ']|[^\\s' + CJK + ']+|\\s+', 'g');

/** 按最大宽度换行：中文逐字可断，西文按词断，过长的词再逐字拆。 */
export function wrapText(text: string, font: string, maxWidth: number): string[] {
  const out: string[] = [];
  for (const para of text.split('\n')) {
    const tokens = para.match(TOKEN_RE) ?? [];
    let line = '';
    const push = (): void => {
      out.push(line.replace(/\s+$/, ''));
      line = '';
    };
    for (const tk of tokens) {
      if (line === '' && /^\s+$/.test(tk)) continue;
      if (measureText(line + tk, font) <= maxWidth) {
        line += tk;
        continue;
      }
      if (line !== '') push();
      let rest = line === '' ? tk : tk.replace(/^\s+/, '');
      while (measureText(rest, font) > maxWidth && rest.length > 1) {
        let cut = 1;
        while (cut < rest.length && measureText(rest.slice(0, cut + 1), font) <= maxWidth) cut++;
        out.push(rest.slice(0, cut));
        rest = rest.slice(cut);
      }
      line = rest;
    }
    out.push(line.replace(/\s+$/, ''));
  }
  return out.length ? out : [''];
}

const sizeCache = new Map<string, NodeSize>();

function nodeSize(title: string, depth: number, badge: string, isDraft: boolean): NodeSize {
  const style = DEPTH_STYLES[Math.min(depth, DEPTH_STYLES.length - 1)];
  const key = depth + '\u0000' + badge + '\u0000' + (isDraft ? '\u0001' : '') + title;
  const hit = sizeCache.get(key);
  if (hit) return hit;
  const lines = wrapText(title, style.font, style.maxText);
  let textW = 0;
  for (const l of lines) textW = Math.max(textW, measureText(l, style.font));
  if (isDraft) textW = Math.max(textW, 120);
  const badgeW = badge ? measureText(badge, '600 11px') + 16 : 0;
  const w = Math.ceil(style.padX * 2 + style.icon + style.iconGap + textW + (badgeW ? badgeW + 8 : 0));
  const h = Math.ceil(style.padY * 2 + lines.length * style.line);
  if (sizeCache.size > 6000) sizeCache.clear();
  const out: NodeSize = { w, h, lines, style };
  sizeCache.set(key, out);
  return out;
}

/** 资料主题右上角的资料数量。 */
export function badgeOf(index: NodeIndex, id: string): string {
  const node = index.byId.get(id);
  if (!node || node.storageType !== 'folder') return '';
  const total = index.topicItems.get(id)?.total ?? 0;
  return total > 0 ? String(total) : '';
}

// ---------- 子树块 ----------

interface Ctx {
  index: NodeIndex;
  collapsed: Set<string>;
  draft: DraftSpec | null;
}

interface Block {
  id: string;
  depth: number;
  side: Side;
  parentId: string | null;
  size: NodeSize;
  hidden: number;
  isDraft: boolean;
  isFreeRoot: boolean;
  /** 块尺寸；块内 x 轴朝外（右支向右，左支向左）。 */
  w: number;
  h: number;
  nodeY: number;
  kidX: number;
  kidY: number[];
  kids: Block[];
}

function viewChildren(ctx: Ctx, id: string): string[] {
  const kids = ctx.index.children.get(id) ?? [];
  if (!ctx.draft || ctx.draft.parentId !== id) return kids;
  const out = [...kids];
  const at = ctx.draft.afterId ? out.indexOf(ctx.draft.afterId) : -1;
  out.splice(at >= 0 ? at + 1 : out.length, 0, DRAFT_ID);
  return out;
}

function buildBlock(ctx: Ctx, id: string, depth: number, side: Side, parentId: string | null, isFreeRoot = false): Block {
  const isDraft = id === DRAFT_ID;
  const node: NodeRecord | undefined = isDraft ? undefined : ctx.index.byId.get(id);
  const kids = isDraft || ctx.collapsed.has(id) ? [] : viewChildren(ctx, id);
  const childBlocks = kids.map((k) => buildBlock(ctx, k, depth + 1, side, id));
  const size = nodeSize(node?.title ?? '', depth, isDraft ? '' : badgeOf(ctx.index, id), isDraft);
  const hidden = node && ctx.collapsed.has(id) ? ctx.index.descendants.get(id) ?? 0 : 0;
  const base: Block = {
    id,
    depth,
    side,
    parentId,
    size,
    hidden,
    isDraft,
    isFreeRoot,
    w: size.w,
    h: size.h,
    nodeY: 0,
    kidX: 0,
    kidY: [],
    kids: childBlocks,
  };
  if (!childBlocks.length) return base;
  const gap = depth === 0 ? ROOT_V_GAP : V_GAP;
  const kidY: number[] = [];
  let y = 0;
  childBlocks.forEach((b, i) => {
    if (i > 0) y += gap;
    kidY.push(y);
    y += b.h;
  });
  const kidsH = y;
  base.h = Math.max(size.h, kidsH);
  const shift = (base.h - kidsH) / 2;
  base.nodeY = (base.h - size.h) / 2;
  base.kidX = size.w + H_GAP;
  base.kidY = kidY.map((v) => v + shift);
  base.w = size.w + H_GAP + Math.max(...childBlocks.map((b) => b.w));
  return base;
}

function edgePath(from: Rect, to: Rect, side: Side): string {
  const x1 = side === 'right' ? from.x + from.w : from.x;
  const y1 = from.y + from.h / 2;
  const x2 = side === 'right' ? to.x : to.x + to.w;
  const y2 = to.y + to.h / 2;
  const dx = (x2 - x1) * 0.5;
  return 'M ' + x1 + ' ' + y1 + ' C ' + (x1 + dx) + ' ' + y1 + ', ' + (x2 - dx) + ' ' + y2 + ', ' + x2 + ' ' + y2;
}

function placeBlock(
  ctx: Ctx,
  b: Block,
  x: number,
  y: number,
  parentBox: Rect | null,
  out: PlacedNode[],
  edges: Edge[],
  groups: SiblingGroup[],
): void {
  const right = b.side === 'right';
  const box: Rect = { x: right ? x : x + b.w - b.size.w, y: y + b.nodeY, w: b.size.w, h: b.size.h };
  const node = b.isDraft ? undefined : ctx.index.byId.get(b.id);
  out.push({
    id: b.id,
    box,
    block: { x, y, w: b.w, h: b.h },
    depth: b.depth,
    side: b.side,
    parentId: b.parentId,
    lines: b.size.lines,
    fontSize: b.size.style.size,
    lineHeight: b.size.style.line,
    padX: b.size.style.padX,
    iconSize: b.size.style.icon,
    iconGap: b.size.style.iconGap,
    storageType: b.isDraft ? (ctx.draft?.storageType ?? 'folder') : node?.storageType ?? 'text',
    hidden: b.hidden,
    isDraft: b.isDraft,
    isFreeRoot: b.isFreeRoot,
  });
  if (parentBox) {
    edges.push({ key: b.parentId + '>' + b.id, from: b.parentId as string, to: b.id, side: b.side, depth: b.depth, d: edgePath(parentBox, box, b.side) });
  }
  if (!b.kids.length) return;
  const gap = b.depth === 0 ? ROOT_V_GAP : V_GAP;
  const blocks = b.kids.map((k, i) => {
    const kx = right ? x + b.kidX : x + b.w - b.kidX - k.w;
    const ky = y + b.kidY[i];
    placeBlock(ctx, k, kx, ky, box, out, edges, groups);
    return { id: k.id, top: ky, bottom: ky + k.h, left: kx, right: kx + k.w };
  });
  const inner = right ? box.x + box.w : box.x;
  const outer = right ? Math.max(...blocks.map((k) => k.right)) : Math.min(...blocks.map((k) => k.left));
  groups.push({ parentId: b.id, side: b.side, gap, blocks, x1: Math.min(inner, outer), x2: Math.max(inner, outer) });
}

function visibleWeight(ctx: Ctx, id: string): number {
  if (ctx.collapsed.has(id)) return 0;
  let n = 0;
  for (const k of ctx.index.children.get(id) ?? []) n += 1 + visibleWeight(ctx, k);
  return n;
}

function emptyLayout(focusId: string, origin: { x: number; y: number }): Layout {
  return { focusId, origin, nodes: [], byId: new Map(), edges: [], groups: [], bounds: { x: 0, y: 0, w: 0, h: 0 }, stub: null };
}

export function computeLayout(index: NodeIndex, opts: LayoutOptions): Layout {
  const ctx: Ctx = { index, collapsed: new Set(opts.collapsed), draft: opts.draft ?? null };
  const origin = opts.origin ?? { x: 0, y: 0 };
  const focus = index.byId.get(opts.focusId);
  if (!focus) return emptyLayout(opts.focusId, origin);

  const nodes: PlacedNode[] = [];
  const edges: Edge[] = [];
  const groups: SiblingGroup[] = [];

  const size = nodeSize(focus.title, 0, badgeOf(index, focus.id), false);
  const focusBox: Rect = { x: -size.w / 2, y: -size.h / 2, w: size.w, h: size.h };
  nodes.push({
    id: focus.id,
    box: focusBox,
    block: focusBox,
    depth: 0,
    side: 'center',
    parentId: null,
    lines: size.lines,
    fontSize: size.style.size,
    lineHeight: size.style.line,
    padX: size.style.padX,
    iconSize: size.style.icon,
    iconGap: size.style.iconGap,
    storageType: focus.storageType,
    hidden: 0,
    isDraft: false,
    isFreeRoot: false,
  });

  // 焦点的子主题按可见后代数贪心分到左右两侧；自由分支根作为焦点时全部放右侧。
  const kids = viewChildren(ctx, focus.id);
  const focusIsFree = index.branch.get(focus.id)?.kind === 'free';
  const right: number[] = [];
  const left: number[] = [];
  let wr = 0;
  let wl = 0;
  kids.forEach((k, i) => {
    const weight = visibleWeight(ctx, k) + 1;
    if (focusIsFree || wr <= wl) {
      right.push(i);
      wr += weight;
    } else {
      left.push(i);
      wl += weight;
    }
  });
  for (const side of ['right', 'left'] as const) {
    const idxs = side === 'right' ? right : left;
    if (!idxs.length) continue;
    const blocks = idxs.map((i) => buildBlock(ctx, kids[i], 1, side, focus.id));
    const total = blocks.reduce((s, b) => s + b.h, 0) + ROOT_V_GAP * (blocks.length - 1);
    let y = -total / 2;
    const placed: { id: string; top: number; bottom: number; left: number; right: number }[] = [];
    blocks.forEach((b, i) => {
      if (i > 0) y += ROOT_V_GAP;
      const x = side === 'right' ? focusBox.x + focusBox.w + H_GAP : focusBox.x - H_GAP - b.w;
      const start = nodes.length;
      placeBlock(ctx, b, x, y, focusBox, nodes, edges, groups);
      const p = nodes[start];
      placed.push({ id: b.id, top: y, bottom: y + b.h, left: x, right: x + b.w });
      void p;
      y += b.h;
    });
    const inner = side === 'right' ? focusBox.x + focusBox.w : focusBox.x;
    const outer = side === 'right' ? Math.max(...placed.map((k) => k.right)) : Math.min(...placed.map((k) => k.left));
    groups.push({ parentId: focus.id, side, gap: ROOT_V_GAP, blocks: placed, x1: Math.min(inner, outer), x2: Math.max(inner, outer) });
  }

  // 自由分支：根框中心落在它的世界坐标上。
  if (opts.free) {
    for (const id of index.freeRoots) {
      if (id === focus.id) continue;
      const n = index.byId.get(id);
      if (!n || n.placement.kind !== 'free') continue;
      const side: Side = n.placement.x >= 0 ? 'right' : 'left';
      const b = buildBlock(ctx, id, 1, side, null, true);
      const cx = n.placement.x - origin.x;
      const cy = n.placement.y - origin.y;
      const x = side === 'right' ? cx - b.size.w / 2 : cx + b.size.w / 2 - b.w;
      placeBlock(ctx, b, x, cy - b.h / 2, null, nodes, edges, groups);
    }
  }

  let stub: Layout['stub'] = null;
  const parentId = index.parent.get(focus.id);
  const parentNode = parentId !== undefined ? index.byId.get(parentId) : undefined;
  if (parentId !== undefined && parentNode && index.branch.get(parentId)?.kind !== 'trash') {
    const label = parentNode.title.length > 26 ? parentNode.title.slice(0, 25) + '…' : parentNode.title;
    const sw = Math.ceil(measureText(label, '500 12px') + 44);
    const sh = 26;
    stub = { id: parentId, title: parentNode.title, label, box: { x: -sw / 2, y: focusBox.y - 38 - sh, w: sw, h: sh } };
  }

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const n of nodes) {
    minX = Math.min(minX, n.box.x);
    minY = Math.min(minY, n.box.y);
    maxX = Math.max(maxX, n.box.x + n.box.w);
    maxY = Math.max(maxY, n.box.y + n.box.h);
  }
  if (stub) {
    minY = Math.min(minY, stub.box.y);
    maxX = Math.max(maxX, stub.box.x + stub.box.w);
    minX = Math.min(minX, stub.box.x);
  }
  const byId = new Map(nodes.map((n) => [n.id, n] as const));
  return { focusId: focus.id, origin, nodes, byId, edges, groups, bounds: { x: minX, y: minY, w: maxX - minX, h: maxY - minY }, stub };
}

// ---------- 拖动落点 ----------

export type DropTarget =
  | { kind: 'none' }
  | { kind: 'invalid'; nodeId: string | null; reason: string }
  | { kind: 'child'; nodeId: string }
  | {
      kind: 'insert';
      parentId: string;
      /** 插入到第几个同级之前；等于同级数量时表示放到最后。 */
      index: number;
      siblingId: string;
      before: boolean;
      side: Side;
      lineY: number;
      x1: number;
      x2: number;
    }
  | { kind: 'free'; x: number; y: number };

function insertTarget(g: SiblingGroup, index: number, dragIds: ReadonlySet<string>): DropTarget {
  const n = g.blocks.length;
  // 紧邻插入点的同级就是被拖动的主题本身：放回原位，不产生操作。
  const prev = index > 0 ? g.blocks[index - 1] : null;
  const next = index < n ? g.blocks[index] : null;
  const adjacent = (prev && dragIds.has(prev.id) ? prev : null) ?? (next && dragIds.has(next.id) ? next : null);
  if (adjacent) {
    return { kind: 'invalid', nodeId: adjacent.id, reason: '已经在该位置' };
  }
  const lineY = index === 0 ? g.blocks[0].top - g.gap / 2 : index === n ? g.blocks[n - 1].bottom + g.gap / 2 : (g.blocks[index - 1].bottom + g.blocks[index].top) / 2;
  const before = index < n;
  return { kind: 'insert', parentId: g.parentId, index, siblingId: before ? g.blocks[index].id : g.blocks[n - 1].id, before, side: g.side, lineY, x1: g.x1, x2: g.x2 };
}

/** 紧贴主题框的容差（视图坐标）：上下沿之外算插入线，左右沿之外算“作为子主题”。 */
const NEAR = 16;

/**
 * 视图坐标 (x, y) 处的落点。dragIds 是被拖动的主题及其全部后代。
 * 节点中央 → 作为子主题；节点上下沿与同级之间的空隙 → 插入线；其余空白 → 放到画布。
 * 紧贴主题框（NEAR 以内）时按最近的边处理，避免在主题旁边松手却变成“放到画布”。
 */
export function hitTest(layout: Layout, x: number, y: number, dragIds: ReadonlySet<string>): DropTarget {
  let hit: PlacedNode | null = null;
  for (const n of layout.nodes) {
    const b = n.box;
    if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) {
      hit = n;
      break;
    }
  }
  if (hit) {
    if (hit.isDraft) return { kind: 'none' };
    if (dragIds.has(hit.id)) return { kind: 'invalid', nodeId: hit.id, reason: '不能放到自己或自己的下级' };
    if (hit.depth === 0 || hit.isFreeRoot || !hit.parentId) return { kind: 'child', nodeId: hit.id };
    const rel = (y - hit.box.y) / hit.box.h;
    if (rel >= 0.3 && rel <= 0.7) return { kind: 'child', nodeId: hit.id };
    const group = layout.groups.find((g) => g.parentId === hit.parentId && g.blocks.some((k) => k.id === hit.id));
    if (!group) return { kind: 'child', nodeId: hit.id };
    if (dragIds.has(group.parentId)) return { kind: 'invalid', nodeId: hit.id, reason: '不能放到自己或自己的下级' };
    return insertTarget(group, rel < 0.3 ? group.blocks.findIndex((k) => k.id === hit.id) : group.blocks.findIndex((k) => k.id === hit.id) + 1, dragIds);
  }
  for (const g of layout.groups) {
    if (x < g.x1 || x > g.x2) continue;
    if (dragIds.has(g.parentId)) return { kind: 'invalid', nodeId: g.parentId, reason: '不能放到自己或自己的下级' };
    for (let k = 0; k <= g.blocks.length; k++) {
      const prev = k > 0 ? g.blocks[k - 1] : null;
      const next = k < g.blocks.length ? g.blocks[k] : null;
      const top = prev ? prev.bottom : (next as (typeof g.blocks)[number]).top - g.gap;
      const bottom = next ? next.top : (prev as (typeof g.blocks)[number]).bottom + g.gap;
      if (y >= top && y <= bottom) return insertTarget(g, k, dragIds);
    }
  }
  let near: PlacedNode | null = null;
  let nearD = NEAR;
  let nearDx = 0;
  let nearDy = 0;
  for (const n of layout.nodes) {
    if (n.isDraft) continue;
    const b = n.box;
    const dx = x < b.x ? b.x - x : x > b.x + b.w ? x - (b.x + b.w) : 0;
    const dy = y < b.y ? b.y - y : y > b.y + b.h ? y - (b.y + b.h) : 0;
    const d = Math.hypot(dx, dy);
    if (d <= nearD) {
      near = n;
      nearD = d;
      nearDx = dx;
      nearDy = dy;
    }
  }
  if (near) {
    if (dragIds.has(near.id)) return { kind: 'invalid', nodeId: near.id, reason: '不能放到自己或自己的下级' };
    const group = near.parentId ? layout.groups.find((g) => g.parentId === near.parentId && g.blocks.some((k) => k.id === near.id)) : undefined;
    if (group && nearDy > 0 && nearDy >= nearDx) {
      if (dragIds.has(group.parentId)) return { kind: 'invalid', nodeId: near.id, reason: '不能放到自己或自己的下级' };
      const i = group.blocks.findIndex((k) => k.id === near.id);
      return insertTarget(group, y < near.box.y ? i : i + 1, dragIds);
    }
    return { kind: 'child', nodeId: near.id };
  }
  return { kind: 'free', x, y };
}

/** 把一棵子树当作自由分支摆到视图坐标 (cx, cy)，用于“放到画布”的预览。 */
export function layoutDetached(
  index: NodeIndex,
  nodeId: string,
  cx: number,
  cy: number,
  side: Side,
  collapsed: Iterable<string>,
): { nodes: PlacedNode[]; block: Rect; rootW: number; rootH: number } {
  const ctx: Ctx = { index, collapsed: new Set(collapsed), draft: null };
  const b = buildBlock(ctx, nodeId, 1, side, null, true);
  const x = side === 'right' ? cx - b.size.w / 2 : cx + b.size.w / 2 - b.w;
  const y = cy - b.h / 2;
  const nodes: PlacedNode[] = [];
  placeBlock(ctx, b, x, y, null, nodes, [], []);
  return { nodes, block: { x, y, w: b.w, h: b.h }, rootW: b.size.w, rootH: b.size.h };
}

export function rectsOverlap(a: Rect, b: Rect, margin = 0): boolean {
  return a.x < b.x + b.w + margin && a.x + a.w + margin > b.x && a.y < b.y + b.h + margin && a.y + a.h + margin > b.y;
}

/**
 * 从期望位置向外一圈圈找最近的空位：blockAt 给出根框中心在 (cx, cy) 时整棵子树的包围盒。
 * 找不到返回 null。
 */
export function findFreeSpot(
  center: { x: number; y: number },
  blockAt: (cx: number, cy: number) => Rect,
  obstacles: Rect[],
  margin = 16,
  maxRadius = 2400,
  step = 24,
): { x: number; y: number } | null {
  const isFree = (cx: number, cy: number): boolean => {
    const r = blockAt(cx, cy);
    for (const o of obstacles) if (rectsOverlap(r, o, margin)) return false;
    return true;
  };
  if (isFree(center.x, center.y)) return center;
  const dirs = 16;
  for (let ring = 1; ring * step <= maxRadius; ring++) {
    const r = ring * step;
    for (let i = 0; i < dirs; i++) {
      const a = ((i + (ring % 2) * 0.5) / dirs) * Math.PI * 2;
      const cx = center.x + Math.cos(a) * r;
      const cy = center.y + Math.sin(a) * r;
      if (isFree(cx, cy)) return { x: cx, y: cy };
    }
  }
  return null;
}
