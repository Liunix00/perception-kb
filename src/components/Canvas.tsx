
// 左侧导图画布：SVG 绘制，焦点居中，左右分支以曲线连接。
// 负责选择、重命名、新建命名、拖动落点预览、画布缩放平移，以及从系统拖入文件。

import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { isComposing } from '../api';
import { drag } from '../drag';
import { DRAFT_ID, FONT_FAMILY, hitTest, measureText, type Layout, type PlacedNode } from '../layout';
import { subtreeOf } from '../model';
import { useKb, type DragState } from '../store';
import { colorOf, tintOf, type BranchColor } from '../theme';
import { FOLDER_PATH, Icon, TEXT_PATH } from './icons';

const CENTER_FILL = '#0f172a';

function stop(e: { stopPropagation: () => void }): void {
  e.stopPropagation();
}

export function Canvas() {
  const ref = useRef<HTMLDivElement>(null);
  const layout = useKb((s) => s.layout);
  const index = useKb((s) => s.index);
  const pan = useKb((s) => s.pan);
  const zoom = useKb((s) => s.zoom);
  const selectedId = useKb((s) => s.selectedId);
  const draft = useKb((s) => s.draft);
  const renamingId = useKb((s) => s.renamingId);
  const dragState = useKb((s) => s.drag);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [panning, setPanning] = useState(false);
  const [fileDrop, setFileDrop] = useState<string | null>(null);
  const panRef = useRef<{ x0: number; y0: number; px: number; py: number } | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const apply = (): void => {
      const r = el.getBoundingClientRect();
      setSize({ w: r.width, h: r.height });
      useKb.getState().setCanvasSize(r.width, r.height);
    };
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    const onWheel = (e: WheelEvent): void => {
      e.preventDefault();
      const s = useKb.getState();
      const r = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) {
        // 触控板捏合与 Ctrl+滚轮：围绕指针缩放
        s.setZoom(s.zoom * Math.exp(-e.deltaY * 0.0025), { x: e.clientX - r.left, y: e.clientY - r.top });
      } else {
        s.setPan({ x: s.pan.x - e.deltaX, y: s.pan.y - e.deltaY });
      }
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      ro.disconnect();
      el.removeEventListener('wheel', onWheel);
    };
  }, []);

  const dragIds = useMemo(() => {
    if (!dragState || !index) return new Set<string>();
    return new Set([dragState.source.nodeId, ...subtreeOf(index, dragState.source.nodeId)]);
  }, [dragState?.source.nodeId, index]);

  const tx = size.w / 2 + pan.x;
  const ty = size.h / 2 + pan.y;

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (e.button !== 0) return;
    const el = ref.current;
    if (!el) return;
    // 画布内的控件（缩放按钮、命名输入框）自己处理指针事件。这里既不能抢焦点，
    // 也不能捕获指针：一旦捕获，mouseup 会被重定向到画布，click 不再落在按钮上。
    const t = e.target instanceof Element ? e.target : null;
    if (t && t.closest('button, input, textarea, select, a[href], [contenteditable="true"]')) return;
    el.focus();
    el.setPointerCapture(e.pointerId);
    panRef.current = { x0: e.clientX, y0: e.clientY, px: pan.x, py: pan.y };
    setPanning(true);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const p = panRef.current;
    if (!p) return;
    useKb.getState().setPan({ x: p.px + e.clientX - p.x0, y: p.py + e.clientY - p.y0 });
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>): void => {
    if (!panRef.current) return;
    panRef.current = null;
    setPanning(false);
    ref.current?.releasePointerCapture(e.pointerId);
  };

  const navigate = (key: 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight'): void => {
    const s = useKb.getState();
    const lay = s.layout;
    const id = s.selectedId;
    if (!lay || !id) return;
    const cur = lay.byId.get(id);
    if (!cur) return;
    let next: string | null = null;
    if (key === 'ArrowUp' || key === 'ArrowDown') {
      const g = cur.parentId ? lay.groups.find((x) => x.parentId === cur.parentId) : undefined;
      if (g) {
        const i = g.blocks.findIndex((b) => b.id === id);
        next = g.blocks[i + (key === 'ArrowUp' ? -1 : 1)]?.id ?? null;
      }
    } else {
      // 右支：右键走向下级、左键走向上级；左支相反；焦点左右各走一侧。
      const outward = cur.side === 'left' ? key === 'ArrowLeft' : key === 'ArrowRight';
      if (outward) {
        const want = cur.side === 'center' ? (key === 'ArrowRight' ? 'right' : 'left') : cur.side;
        const g = lay.groups.find((x) => x.parentId === id && x.side === want);
        if (g) next = g.blocks[0]?.id ?? null;
        else if (cur.hidden > 0) {
          s.expand(id);
          return;
        }
      } else if (cur.parentId) {
        next = cur.parentId;
      }
    }
    if (next) s.select(next);
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (isComposing(e.nativeEvent)) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const s = useKb.getState();
    switch (e.key) {
      case 'Escape':
        if (s.draft) s.cancelDraft();
        else if (s.renamingId) s.cancelRename();
        else if (s.menu) s.setMenu(null);
        return;
      case 'Tab':
        e.preventDefault();
        s.startDraft(e.shiftKey ? 'text-child' : 'child');
        return;
      case 'Enter':
        e.preventDefault();
        s.startDraft('sibling');
        return;
      case 'Delete':
      case 'Backspace':
        e.preventDefault();
        if (s.selectedId) void s.trashNode(s.selectedId);
        return;
      case 'F2':
        e.preventDefault();
        if (s.selectedId) s.startRename(s.selectedId);
        return;
      case 'ArrowUp':
      case 'ArrowDown':
      case 'ArrowLeft':
      case 'ArrowRight':
        e.preventDefault();
        navigate(e.key);
        return;
      default:
        return;
    }
  };

  // 从系统文件管理器拖入文件：落在哪个主题上就加入哪个主题，否则加入选中主题。
  const dropTopic = (clientX: number, clientY: number): string | null => {
    const s = useKb.getState();
    const el = ref.current;
    if (!s.layout || !el) return s.selectedId;
    const r = el.getBoundingClientRect();
    const vx = (clientX - r.left - size.w / 2 - s.pan.x) / s.zoom;
    const vy = (clientY - r.top - size.h / 2 - s.pan.y) / s.zoom;
    const hit = hitTest(s.layout, vx, vy, new Set());
    if (hit.kind === 'child') return hit.nodeId;
    if (hit.kind === 'insert') return hit.parentId;
    return s.selectedId;
  };
  const onDragOver = (e: React.DragEvent<HTMLDivElement>): void => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
    setFileDrop(dropTopic(e.clientX, e.clientY));
  };
  const onDrop = (e: React.DragEvent<HTMLDivElement>): void => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    const s = useKb.getState();
    const topicId = fileDrop ?? dropTopic(e.clientX, e.clientY);
    setFileDrop(null);
    const paths = Array.from(e.dataTransfer.files)
      .map((f) => window.kb.pathForFile(f))
      .filter((p) => !!p);
    if (!paths.length) return;
    const node = topicId && s.index ? s.index.byId.get(topicId) : undefined;
    if (!node) {
      s.toast('info', '请先选中一个资料主题');
      return;
    }
    if (node.storageType !== 'folder') {
      s.toast('info', '「' + node.title + '」是纯文字主题，请拖到资料主题上，或先为它建立资料目录');
      return;
    }
    void s.addFiles(node.id, paths);
  };

  const editing = (() => {
    if (!layout) return null;
    if (draft) {
      const p = layout.byId.get(DRAFT_ID);
      return p ? { placed: p, kind: 'draft' as const, title: '' } : null;
    }
    if (renamingId) {
      const p = layout.byId.get(renamingId);
      const title = index?.byId.get(renamingId)?.title ?? '';
      return p ? { placed: p, kind: 'rename' as const, title } : null;
    }
    return null;
  })();

  return (
    <div
      className={'canvas' + (panning ? ' panning' : '')}
      data-canvas="true"
      data-testid="canvas"
      ref={ref}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onKeyDown={onKeyDown}
      onContextMenu={(e) => {
        e.preventDefault();
        useKb.getState().setMenu(null);
      }}
      onDragOver={onDragOver}
      onDragLeave={() => setFileDrop(null)}
      onDrop={onDrop}
    >
      {layout && index ? (
        <svg className="map" width={size.w} height={size.h} style={{ fontFamily: FONT_FAMILY }}>
          <g transform={'translate(' + tx + ', ' + ty + ') scale(' + zoom + ')'}>
            <g className="edges">
              {layout.edges.map((edge) => {
                const color = colorOf(index, edge.to);
                return (
                  <path
                    key={edge.key}
                    d={edge.d}
                    fill="none"
                    stroke={color.main}
                    strokeOpacity={edge.depth === 1 ? 0.85 : edge.depth === 2 ? 0.6 : 0.42}
                    strokeWidth={edge.depth === 1 ? 2.2 : edge.depth === 2 ? 1.6 : 1.2}
                  />
                );
              })}
            </g>
            {layout.stub && (
              <g className="stub" data-testid="parent-stub" onPointerDown={stop} onClick={() => useKb.getState().focus((layout.stub as NonNullable<Layout['stub']>).id)}>
                <path
                  d={'M 0 ' + (layout.stub.box.y + layout.stub.box.h) + ' L 0 ' + ((layout.byId.get(layout.focusId)?.box.y ?? 0) - 3)}
                  stroke="#94a3b8"
                  strokeWidth={1.5}
                  strokeDasharray="3 3"
                  fill="none"
                />
                <rect x={layout.stub.box.x} y={layout.stub.box.y} width={layout.stub.box.w} height={layout.stub.box.h} rx={13} fill="#f1f5f9" stroke="#cbd5e1" />
                <text x={0} y={layout.stub.box.y + 17} textAnchor="middle" fontSize={12} fontWeight={500} fill="#475569">
                  {'↑ ' + layout.stub.label}
                </text>
              </g>
            )}
            <g className="nodes">
              {layout.nodes.map((n) => {
                const color = colorOf(index, n.id);
                const items = index.topicItems.get(n.id);
                const problems = (index.problemsByNode.get(n.id) ?? []).filter((p) => p.severity !== 'info');
                const highlight = fileDrop === n.id ? 'child' : dragState && dragState.drop.kind === 'child' && dragState.drop.nodeId === n.id ? 'child' : null;
                return (
                  <NodeView
                    key={n.id}
                    n={n}
                    color={color}
                    selected={selectedId === n.id}
                    dimmed={dragIds.has(n.id)}
                    highlight={highlight}
                    badge={items && items.total > 0 ? String(items.total) : ''}
                    badgeWarn={!!items && (items.missingSummary > 0 || items.issues > 0)}
                    hasProblem={problems.length > 0}
                    hasChildren={(index.children.get(n.id)?.length ?? 0) > 0}
                    onPointerDown={(ev) => {
                      if (ev.button !== 0) return;
                      ev.stopPropagation();
                      ref.current?.focus();
                      if (n.isDraft) return;
                      const s = useKb.getState();
                      if (s.selectedId !== n.id) s.select(n.id);
                      drag.begin({ kind: 'canvas', nodeId: n.id }, ev.clientX, ev.clientY);
                    }}
                    onDoubleClick={(ev) => {
                      ev.stopPropagation();
                      if (!n.isDraft) useKb.getState().startRename(n.id);
                    }}
                    onContextMenu={(ev) => {
                      ev.preventDefault();
                      ev.stopPropagation();
                      if (n.isDraft) return;
                      const s = useKb.getState();
                      s.select(n.id);
                      s.setMenu({ nodeId: n.id, x: ev.clientX, y: ev.clientY });
                    }}
                    onToggle={() => useKb.getState().toggleCollapse(n.id)}
                    onAdd={() => {
                      const s = useKb.getState();
                      s.select(n.id);
                      s.startDraft('child');
                    }}
                  />
                );
              })}
            </g>
            {dragState && <DropPreview layout={layout} drag={dragState} />}
          </g>
        </svg>
      ) : null}
      {editing && (
        <NodeEditor
          key={editing.kind + ':' + editing.placed.id}
          placed={editing.placed}
          kind={editing.kind}
          title={editing.title}
          left={tx + editing.placed.box.x * zoom + 2}
          top={ty + editing.placed.box.y * zoom + 2}
          width={editing.placed.box.w * zoom - 4}
          height={editing.placed.box.h * zoom - 4}
          scale={zoom}
        />
      )}
      <div className="hud">
        <button className="icon-btn" title="缩小" onClick={() => useKb.getState().setZoom(zoom / 1.2)}>
          <Icon name="zoomOut" />
        </button>
        <button className="zoom-label" title="恢复 100%" onClick={() => useKb.getState().setZoom(1)}>
          {Math.round(zoom * 100)}%
        </button>
        <button className="icon-btn" title="放大" onClick={() => useKb.getState().setZoom(zoom * 1.2)}>
          <Icon name="zoomIn" />
        </button>
        <button className="icon-btn" title="适应窗口" onClick={() => useKb.getState().fitView()}>
          <Icon name="fit" />
        </button>
      </div>
      <div className="keys">Tab 子主题 · Enter 同级 · Delete 回收 · F2 重命名 · Ctrl+Z 撤销</div>
    </div>
  );
}

interface NodeViewProps {
  n: PlacedNode;
  color: BranchColor;
  selected: boolean;
  dimmed: boolean;
  highlight: 'child' | null;
  badge: string;
  badgeWarn: boolean;
  hasProblem: boolean;
  hasChildren: boolean;
  onPointerDown: (e: ReactPointerEvent<SVGGElement>) => void;
  onDoubleClick: (e: ReactMouseEvent<SVGGElement>) => void;
  onContextMenu: (e: ReactMouseEvent<SVGGElement>) => void;
  onToggle: () => void;
  onAdd: () => void;
}

function NodeView({ n, color, selected, dimmed, highlight, badge, badgeWarn, hasProblem, hasChildren, onPointerDown, onDoubleClick, onContextMenu, onToggle, onAdd }: NodeViewProps) {
  const { w, h } = n.box;
  const isCenter = n.depth === 0;
  const folder = n.storageType === 'folder';
  const radius = folder ? (isCenter ? 12 : 9) : h / 2;
  const fill = isCenter ? CENTER_FILL : n.isDraft ? '#ffffff' : tintOf(color, n.depth);
  const stroke = isCenter ? CENTER_FILL : color.main;
  const strokeOpacity = isCenter ? 1 : n.depth === 1 ? 1 : n.depth === 2 ? 0.62 : 0.42;
  const textColor = isCenter ? '#ffffff' : '#0f172a';
  const iconColor = isCenter ? '#cbd5e1' : color.main;
  const textX = n.padX + n.iconSize + n.iconGap;
  const firstBaseline = (h - n.lines.length * n.lineHeight) / 2 + n.lineHeight * 0.8;
  const badgeW = badge ? measureText(badge, '600 11px') + 16 : 0;
  const title = n.lines.join('');

  return (
    <g
      className={'node' + (selected ? ' selected' : '') + (dimmed ? ' dimmed' : '') + (n.isDraft ? ' draft' : '') + (n.isFreeRoot ? ' free' : '')}
      data-node-id={n.id}
      data-node-title={title}
      data-depth={n.depth}
      data-storage={n.storageType}
      transform={'translate(' + n.box.x + ', ' + n.box.y + ')'}
      role="button"
      aria-label={title || '新主题'}
      onPointerDown={onPointerDown}
      onDoubleClick={onDoubleClick}
      onContextMenu={onContextMenu}
    >
      {selected && !dimmed && <rect className="sel-ring" x={-5} y={-5} width={w + 10} height={h + 10} rx={radius + 5} fill="none" stroke="#111827" strokeWidth={2.5} />}
      {highlight && <rect x={-7} y={-7} width={w + 14} height={h + 14} rx={radius + 7} fill="#3b82f6" fillOpacity={0.14} stroke="#2563eb" strokeWidth={3} />}
      {n.isFreeRoot && <rect x={-4} y={-4} width={w + 8} height={h + 8} rx={radius + 4} fill="none" stroke="#94a3b8" strokeWidth={1.4} strokeDasharray="5 4" />}
      <rect
        className="body"
        data-testid="node-box"
        width={w}
        height={h}
        rx={radius}
        fill={fill}
        stroke={stroke}
        strokeOpacity={strokeOpacity}
        strokeWidth={isCenter ? 2 : n.depth === 1 ? 1.8 : 1.3}
        strokeDasharray={n.isDraft ? '5 4' : !folder && !isCenter ? '6 3' : undefined}
      />
      <g transform={'translate(' + n.padX + ', ' + (h - n.iconSize) / 2 + ') scale(' + n.iconSize / 24 + ')'} pointerEvents="none">
        <path d={folder ? FOLDER_PATH : TEXT_PATH} fill={folder ? iconColor : 'none'} fillOpacity={folder ? (isCenter ? 0.35 : 0.2) : 0} stroke={iconColor} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" />
      </g>
      <text x={textX} y={firstBaseline} fontSize={n.fontSize} fontWeight={isCenter ? 700 : n.depth === 1 ? 600 : n.depth === 2 ? 500 : 400} fill={textColor} pointerEvents="none">
        {n.lines.map((line, i) => (
          <tspan key={i} x={textX} dy={i === 0 ? 0 : n.lineHeight}>
            {line}
          </tspan>
        ))}
      </text>
      {badge && (
        <g transform={'translate(' + (w - n.padX + 2) + ', ' + h / 2 + ')'} pointerEvents="none">
          <rect x={-badgeW} y={-9} width={badgeW} height={18} rx={9} fill={color.main} fillOpacity={isCenter ? 0.35 : 0.14} />
          <text x={-badgeW / 2} y={4} textAnchor="middle" fontSize={11} fontWeight={600} fill={isCenter ? '#e2e8f0' : color.main}>
            {badge}
          </text>
          {badgeWarn && <circle cx={-2} cy={-8} r={3.6} fill="#f59e0b" stroke="#fff" strokeWidth={1} />}
        </g>
      )}
      {hasProblem && (
        <g transform={'translate(2, 2)'} pointerEvents="none">
          <circle r={8} fill="#fef3c7" stroke="#f59e0b" strokeWidth={1.2} />
          <text y={4} textAnchor="middle" fontSize={11} fontWeight={700} fill="#b45309">
            !
          </text>
        </g>
      )}
      {n.isFreeRoot && (
        <text x={w / 2} y={-9} textAnchor="middle" fontSize={11} fontWeight={600} fill="#64748b" pointerEvents="none">
          未挂接
        </text>
      )}
      {n.hidden > 0 && (
        <g
          className="collapsed-badge"
          data-testid="collapsed-badge"
          transform={'translate(' + (n.side === 'left' ? -12 : w + 12) + ', ' + h / 2 + ')'}
          onPointerDown={stop}
          onClick={(e) => {
            e.stopPropagation();
            onToggle();
          }}
        >
          <circle r={10} fill={color.main} />
          <text y={3.6} textAnchor="middle" fontSize={10} fontWeight={700} fill="#fff">
            {n.hidden > 99 ? '99+' : n.hidden}
          </text>
        </g>
      )}
      {!n.isDraft && !dimmed && (
        <g className="hover-tools" transform={'translate(' + (w - 10) + ', -10)'}>
          {hasChildren && (
            <g
              className="tool"
              data-testid="collapse-toggle"
              transform="translate(-21, 0)"
              onPointerDown={stop}
              onClick={(e) => {
                e.stopPropagation();
                onToggle();
              }}
            >
              <circle r={9.5} />
              <path d="M-4 0H4" />
            </g>
          )}
          <g
            className="tool"
            data-testid="add-child"
            onPointerDown={stop}
            onClick={(e) => {
              e.stopPropagation();
              onAdd();
            }}
          >
            <circle r={9.5} />
            <path d="M-4 0H4M0 -4V4" />
          </g>
        </g>
      )}
    </g>
  );
}

function Tag({ x, y, text, tone }: { x: number; y: number; text: string; tone: 'info' | 'error' }) {
  const w = measureText(text, '600 12px') + 20;
  return (
    <g transform={'translate(' + (x - w / 2) + ', ' + y + ')'} pointerEvents="none">
      <rect width={w} height={24} rx={7} fill={tone === 'error' ? '#dc2626' : '#2563eb'} />
      <text x={w / 2} y={16} textAnchor="middle" fontSize={12} fontWeight={600} fill="#fff">
        {text}
      </text>
    </g>
  );
}

function DropPreview({ layout, drag: d }: { layout: Layout; drag: DragState }) {
  const drop = d.drop;
  if (drop.kind === 'child') {
    const n = layout.byId.get(drop.nodeId);
    if (!n) return null;
    const r = n.box;
    return (
      <g pointerEvents="none" data-testid="drop-child">
        <Tag x={r.x + r.w / 2} y={r.y + r.h + 12} text="作为子主题" tone="info" />
      </g>
    );
  }
  if (drop.kind === 'insert') {
    const innerX = drop.side === 'right' ? drop.x1 : drop.x2;
    return (
      <g pointerEvents="none" data-testid="drop-insert">
        <line x1={drop.x1} y1={drop.lineY} x2={drop.x2} y2={drop.lineY} stroke="#2563eb" strokeWidth={3} strokeLinecap="round" />
        <circle cx={innerX} cy={drop.lineY} r={5.5} fill="#2563eb" />
        <Tag x={(drop.x1 + drop.x2) / 2} y={drop.lineY + 9} text="插入到这里" tone="info" />
      </g>
    );
  }
  if (drop.kind === 'free') {
    const root = d.freeNodes?.[0];
    return (
      <g pointerEvents="none" data-testid="drop-free">
        {d.freeNodes?.map((n) => (
          <rect key={n.id} x={n.box.x} y={n.box.y} width={n.box.w} height={n.box.h} rx={8} fill="#3b82f6" fillOpacity={0.08} stroke="#2563eb" strokeWidth={1.6} strokeDasharray="6 4" />
        ))}
        {root && <Tag x={root.box.x + root.box.w / 2} y={root.box.y - 32} text={d.freeShifted ? '放到画布（未挂接，已挪到最近的空位）' : '放到画布（未挂接）'} tone="info" />}
      </g>
    );
  }
  if (drop.kind === 'invalid') {
    const n = drop.nodeId ? layout.byId.get(drop.nodeId) : null;
    if (!n) return null;
    const r = n.box;
    return (
      <g pointerEvents="none" data-testid="drop-invalid">
        <rect x={r.x - 7} y={r.y - 7} width={r.w + 14} height={r.h + 14} rx={12} fill="#dc2626" fillOpacity={0.1} stroke="#dc2626" strokeWidth={2.5} />
        <Tag x={r.x + r.w / 2} y={r.y + r.h + 12} text={'无效落点：' + drop.reason} tone="error" />
      </g>
    );
  }
  return null;
}

function NodeEditor({
  placed,
  kind,
  title,
  left,
  top,
  width,
  height,
  scale,
}: {
  placed: PlacedNode;
  kind: 'draft' | 'rename';
  title: string;
  left: number;
  top: number;
  width: number;
  height: number;
  scale: number;
}) {
  const [text, setText] = useState(title);
  const done = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);
  /** 键盘确认后把焦点还给画布，便于连续建图；点击别处造成的失焦不抢焦点。 */
  const focusCanvas = (steal: boolean): void => {
    const el = document.querySelector('[data-canvas]') as HTMLElement | null;
    if (el && (steal || document.activeElement === document.body || document.activeElement === null)) el.focus();
  };
  const finish = (action: 'commit' | 'cancel' | 'child', fromBlur = false): void => {
    if (done.current) return;
    done.current = true;
    const s = useKb.getState();
    if (action === 'cancel') {
      if (kind === 'draft') s.cancelDraft();
      else s.cancelRename();
    } else if (kind === 'draft') {
      void s.commitDraft(text, action === 'child' ? 'child' : undefined);
    } else {
      void s.commitRename(text);
    }
    if (fromBlur) setTimeout(() => focusCanvas(false), 0);
    else focusCanvas(true);
  };
  const isCenter = placed.depth === 0;
  return (
    <input
      ref={inputRef}
      className="node-editor"
      data-testid="node-editor"
      aria-label={kind === 'draft' ? '新主题名称' : '主题名称'}
      value={text}
      placeholder={kind === 'draft' ? '输入主题名称' : ''}
      style={{
        left,
        top,
        width,
        height,
        fontSize: Math.max(12, placed.fontSize * scale),
        fontWeight: isCenter ? 700 : placed.depth === 1 ? 600 : 500,
        paddingLeft: (placed.padX + placed.iconSize + placed.iconGap) * scale,
        color: isCenter ? '#ffffff' : '#0f172a',
        background: isCenter ? CENTER_FILL : '#ffffff',
        borderRadius: placed.storageType === 'folder' ? (isCenter ? 12 : 9) * scale : height / 2,
      }}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => finish(text.trim() ? 'commit' : 'cancel', true)}
      onKeyDown={(e) => {
        // 输入框内的普通按键不触发画布命令；带 Ctrl/Cmd 的组合键交给全局快捷键。
        if (!e.ctrlKey && !e.metaKey) e.stopPropagation();
        if (isComposing(e.nativeEvent)) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          finish('commit');
        } else if (e.key === 'Escape') {
          e.preventDefault();
          finish('cancel');
        } else if (e.key === 'Tab' && kind === 'draft') {
          e.preventDefault();
          finish('child');
        }
      }}
    />
  );
}
