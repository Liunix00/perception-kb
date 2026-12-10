
// 全局拖动控制器：画布主题与回收块共用一套“按下 → 移动 → 落点预览 → 松手”流程。
// 画布拖动与回收站拖动都从这里进入，Esc 取消，靠近画布边缘自动平移，悬停折叠节点可展开。

import { findFreeSpot, hitTest, layoutDetached, type DropTarget, type PlacedNode, type Rect, type Side } from './layout';
import { subtreeOf } from './model';
import { useKb, type DragSource } from './store';
import type { MoveTarget } from './types';

interface Pending {
  source: DragSource;
  startX: number;
  startY: number;
  active: boolean;
  /** 被拖动的主题及其全部后代。 */
  ids: Set<string>;
  title: string;
  count: number;
  folderCount: number;
}

interface FreeCache {
  key: string;
  spot: { x: number; y: number } | null;
  size: { w: number; h: number; rootW: number } | null;
}

const THRESHOLD = 5;
const EDGE = 46;
const EDGE_SPEED = 13;
/** 指针要在边缘带里连续停留这么多帧才开始自动平移：路过边缘时画布不在指针底下跳动。 */
const EDGE_DWELL_FRAMES = 10;
const HOVER_EXPAND_MS = 650;

let pending: Pending | null = null;
let lastClient = { x: 0, y: 0 };
let raf = 0;
let hover: { nodeId: string; since: number } | null = null;
let freeCache: FreeCache | null = null;
/** 指针连续处在边缘带内的帧数。 */
let edgeFrames = 0;

function canvasRect(): DOMRect | null {
  const el = document.querySelector('[data-canvas]');
  return el ? el.getBoundingClientRect() : null;
}

function beginDrag(source: DragSource, clientX: number, clientY: number): void {
  if (pending) return;
  const s = useKb.getState();
  const index = s.index;
  if (!index) return;
  const node = index.byId.get(source.nodeId);
  if (!node) return;
  if (source.kind === 'canvas' && node.placement.kind === 'root') return;
  const ids = new Set(subtreeOf(index, source.nodeId));
  ids.add(source.nodeId);
  const folderCount = [...ids].filter((id) => index.byId.get(id)?.storageType === 'folder').length;
  pending = {
    source,
    startX: clientX,
    startY: clientY,
    active: false,
    ids,
    title: node.title,
    count: ids.size,
    folderCount,
  };
  lastClient = { x: clientX, y: clientY };
  edgeFrames = 0;
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onCancel);
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('blur', onCancel);
}

function cleanup(): void {
  window.removeEventListener('pointermove', onMove);
  window.removeEventListener('pointerup', onUp);
  window.removeEventListener('pointercancel', onCancel);
  window.removeEventListener('keydown', onKey, true);
  window.removeEventListener('blur', onCancel);
  if (raf) cancelAnimationFrame(raf);
  raf = 0;
  hover = null;
  freeCache = null;
  edgeFrames = 0;
  document.body.classList.remove('dragging');
}

function cancel(): void {
  if (!pending) return;
  const wasActive = pending.active;
  cleanup();
  pending = null;
  useKb.getState().setDrag(null);
  if (wasActive) useKb.getState().toast('info', '已取消拖动，位置未改变');
}

function onCancel(): void {
  if (!pending) return;
  cleanup();
  pending = null;
  useKb.getState().setDrag(null);
}

function onKey(e: KeyboardEvent): void {
  if (e.key === 'Escape' && pending?.active) {
    e.preventDefault();
    e.stopPropagation();
    cancel();
  }
}

function onMove(e: PointerEvent): void {
  if (!pending) return;
  lastClient = { x: e.clientX, y: e.clientY };
  if (!pending.active) {
    if (Math.hypot(e.clientX - pending.startX, e.clientY - pending.startY) < THRESHOLD) return;
    pending.active = true;
    document.body.classList.add('dragging');
    raf = requestAnimationFrame(tick);
  }
  updateDrop();
}

function obstaclesOf(ids: Set<string>, origin: { x: number; y: number }): Rect[] {
  const s = useKb.getState();
  const out: Rect[] = [];
  if (s.layout) {
    for (const n of s.layout.nodes) {
      if (ids.has(n.id) || n.isDraft) continue;
      const r = n.isFreeRoot ? n.block : n.box;
      out.push({ x: r.x + origin.x, y: r.y + origin.y, w: r.w, h: r.h });
    }
  }
  if (s.world) {
    for (const n of s.world.nodes) out.push(n.box);
  }
  return out;
}

function updateDrop(): void {
  const p = pending;
  const s = useKb.getState();
  if (!p || !p.active || !s.layout || !s.index) return;
  const rect = canvasRect();
  const base = {
    source: p.source,
    title: p.title,
    count: p.count,
    folderCount: p.folderCount,
    clientX: lastClient.x,
    clientY: lastClient.y,
  };
  if (!rect || lastClient.x < rect.left || lastClient.x > rect.right || lastClient.y < rect.top || lastClient.y > rect.bottom) {
    hover = null;
    s.setDrag({ ...base, drop: { kind: 'none' }, freeNodes: null, freeShifted: false });
    return;
  }
  const vx = (lastClient.x - rect.left - s.canvasSize.w / 2 - s.pan.x) / s.zoom;
  const vy = (lastClient.y - rect.top - s.canvasSize.h / 2 - s.pan.y) / s.zoom;
  let drop: DropTarget = hitTest(s.layout, vx, vy, p.ids);
  let freeNodes: PlacedNode[] | null = null;
  let freeShifted = false;

  if (drop.kind === 'free') {
    const origin = s.layout.origin;
    const wx = drop.x + origin.x;
    const wy = drop.y + origin.y;
    const side: Side = wx >= 0 ? 'right' : 'left';
    const collapsed = p.source.kind === 'trash' ? [] : s.collapsed;
    const key = side + ':' + Math.round(wx / 12) + ':' + Math.round(wy / 12);
    if (!freeCache || freeCache.key !== key) {
      const size = layoutDetached(s.index, p.source.nodeId, 0, 0, side, collapsed);
      const spot = findFreeSpot(
        { x: wx, y: wy },
        (cx, cy) =>
          side === 'right'
            ? { x: cx - size.rootW / 2, y: cy - size.block.h / 2, w: size.block.w, h: size.block.h }
            : { x: cx + size.rootW / 2 - size.block.w, y: cy - size.block.h / 2, w: size.block.w, h: size.block.h },
        obstaclesOf(p.ids, origin),
      );
      freeCache = { key, spot, size: { w: size.block.w, h: size.block.h, rootW: size.rootW } };
    }
    const spot = freeCache.spot;
    if (!spot) {
      drop = { kind: 'invalid', nodeId: null, reason: '附近没有空位，请移到更空的区域' };
    } else {
      const preview = layoutDetached(s.index, p.source.nodeId, spot.x - origin.x, spot.y - origin.y, side, collapsed);
      freeNodes = preview.nodes;
      freeShifted = Math.hypot(spot.x - wx, spot.y - wy) > 1;
      drop = { kind: 'free', x: Math.round(spot.x), y: Math.round(spot.y) };
    }
  }

  // 悬停在折叠的目标上足够久就展开它，方便把主题放进它的下级。
  if (drop.kind === 'child' && s.collapsed.includes(drop.nodeId)) {
    if (!hover || hover.nodeId !== drop.nodeId) hover = { nodeId: drop.nodeId, since: performance.now() };
  } else {
    hover = null;
  }

  s.setDrag({ ...base, drop, freeNodes, freeShifted });
}

function tick(): void {
  const p = pending;
  if (!p || !p.active) return;
  const s = useKb.getState();
  if (hover && performance.now() - hover.since >= HOVER_EXPAND_MS) {
    const id = hover.nodeId;
    hover = null;
    s.expand(id);
    updateDrop();
  }
  const rect = canvasRect();
  if (rect) {
    let dx = 0;
    let dy = 0;
    if (lastClient.x >= rect.left && lastClient.x < rect.left + EDGE) dx = -1;
    else if (lastClient.x <= rect.right && lastClient.x > rect.right - EDGE) dx = 1;
    if (lastClient.y >= rect.top && lastClient.y < rect.top + EDGE) dy = -1;
    else if (lastClient.y <= rect.bottom && lastClient.y > rect.bottom - EDGE) dy = 1;
    if (dx || dy) {
      // 指针只是路过边缘带（例如从回收站拖进画布）时不平移，停稳之后才开始。
      edgeFrames += 1;
      if (edgeFrames > EDGE_DWELL_FRAMES) {
        const now = useKb.getState();
        now.setPan({ x: now.pan.x - dx * EDGE_SPEED, y: now.pan.y - dy * EDGE_SPEED });
        updateDrop();
      }
    } else {
      edgeFrames = 0;
    }
  }
  raf = requestAnimationFrame(tick);
}

function targetOf(drop: DropTarget): MoveTarget | null {
  if (drop.kind === 'child') return { kind: 'child', parentId: drop.nodeId };
  if (drop.kind === 'insert') return drop.before ? { kind: 'before', siblingId: drop.siblingId } : { kind: 'after', siblingId: drop.siblingId };
  if (drop.kind === 'free') return { kind: 'free', x: drop.x, y: drop.y };
  return null;
}

function onUp(): void {
  const p = pending;
  if (!p) return;
  const active = p.active;
  const drag = useKb.getState().drag;
  cleanup();
  pending = null;
  const s = useKb.getState();
  s.setDrag(null);
  if (!active || !drag) return;
  const target = targetOf(drag.drop);
  if (!target) {
    if (drag.drop.kind === 'invalid' && drag.drop.reason !== '已经在该位置') s.toast('info', drag.drop.reason);
    return;
  }
  if (p.source.kind === 'trash' && p.source.trashId) void s.restoreTrash(p.source.trashId, target);
  else void s.moveNode(p.source.nodeId, target);
}

export const drag = { begin: beginDrag, cancel };
