
// 界面状态与全部用户动作。每个动作都经主进程落盘，再把新快照带回界面。

import { create } from 'zustand';
import { errMsg, kb } from './api';
import { DRAFT_ID, MAX_ZOOM, MIN_ZOOM, computeLayout, type DraftSpec, type DropTarget, type Layout, type PlacedNode } from './layout';
import { ancestorsOf, buildIndex, defaultCollapsed, isWithin, subtreeOf, type NodeIndex } from './model';
import type {
  AddResourcesResult,
  ItemPatch,
  MoveTarget,
  NodeLink,
  NodePatch,
  OpenResult,
  RecentEntry,
  RegisterItemInput,
  Snapshot,
  ViewState,
} from './types';

export type DraftMode = 'child' | 'sibling' | 'text-child';
/** all：已登记的附件；unregistered：目录里尚未登记的条目。 */
export type ItemFilter = 'all' | 'unregistered' | 'todo' | 'issues';

export interface Toast {
  id: number;
  kind: 'info' | 'success' | 'error';
  text: string;
  action?: { label: string; run: () => void };
}

export interface PreviewTarget {
  topicId: string;
  /** 所属条目；项目内文件时为该项目条目。 */
  itemId: string | null;
  name: string;
  /** 绝对路径；外链为 null。 */
  abs: string | null;
  /** kbfile:// 或 http(s):// 地址。 */
  url: string | null;
  /** 预览时可顺手记下的定位类型。 */
  locator: 'page' | 'time' | null;
}

export interface DragSource {
  kind: 'canvas' | 'trash';
  nodeId: string;
  trashId?: string;
}

export interface DragState {
  source: DragSource;
  title: string;
  count: number;
  folderCount: number;
  clientX: number;
  clientY: number;
  drop: DropTarget;
  /** “放到画布”时分支预览（视图坐标）。 */
  freeNodes: PlacedNode[] | null;
  /** 落点被挪到最近空位时为 true（与指针位置不同）。 */
  freeShifted: boolean;
}

export type DialogState =
  | { kind: 'purge'; trashId: string }
  | { kind: 'conflict'; topicId: string; paths: string[]; conflicts: { source: string; target: string }[] }
  | { kind: 'external'; topicId: string }
  | { kind: 'reference'; topicId: string }
  | { kind: 'link'; nodeId: string }
  | { kind: 'confirm'; title: string; message: string; confirmLabel: string; danger: boolean; onConfirm: () => void };

export interface MenuState {
  nodeId: string;
  x: number;
  y: number;
}

export interface KbState {
  phase: 'boot' | 'welcome' | 'library';
  snapshot: Snapshot | null;
  index: NodeIndex | null;
  /** 规范世界布局（总根为原点、默认折叠），用来确定自由分支的世界坐标。 */
  world: Layout | null;
  /** 当前视图布局。 */
  layout: Layout | null;
  recent: RecentEntry[];
  recoveryNote: string | null;

  focusId: string | null;
  selectedId: string | null;
  collapsed: string[];
  pan: { x: number; y: number };
  zoom: number;
  canvasSize: { w: number; h: number };
  /** 打开库时没有可用的保存视图：等画布尺寸已知后自动适配一次。 */
  needsFit: boolean;

  draft: (DraftSpec & { kind: string }) | null;
  renamingId: string | null;
  rightWidth: number;
  trashOpen: boolean;
  trashExpanded: Record<string, boolean>;
  searchOpen: boolean;
  healthOpen: boolean;
  preview: PreviewTarget | null;
  focusItem: { topicId: string; itemId: string } | null;
  itemFilter: ItemFilter;
  drag: DragState | null;
  toasts: Toast[];
  dialog: DialogState | null;
  menu: MenuState | null;

  // 库
  boot: () => Promise<void>;
  newLibrary: () => Promise<void>;
  openLibrary: () => Promise<void>;
  openLibraryDir: (dir: string) => Promise<void>;
  closeLibrary: () => Promise<void>;
  applySnapshot: (snapshot: Snapshot) => void;
  applyOpenInfo: (info: { view: unknown; recoveryNote: string | null }) => void;
  refresh: () => Promise<void>;
  forgetRecent: (dir: string) => Promise<void>;

  // 视图
  focus: (id: string) => void;
  select: (id: string) => void;
  reveal: (id: string) => void;
  goUp: () => void;
  goOverview: () => void;
  toggleCollapse: (id: string) => void;
  expand: (id: string) => void;
  setPan: (pan: { x: number; y: number }) => void;
  setZoom: (zoom: number, anchor?: { x: number; y: number }) => void;
  fitView: () => void;
  setCanvasSize: (w: number, h: number) => void;
  setRightWidth: (w: number) => void;
  setTrashOpen: (open: boolean) => void;
  toggleTrashNode: (id: string) => void;
  setSearchOpen: (open: boolean) => void;
  setHealthOpen: (open: boolean) => void;

  // 主题编辑
  startDraft: (mode: DraftMode) => void;
  commitDraft: (title: string, then?: 'child' | 'sibling') => Promise<void>;
  cancelDraft: () => void;
  startRename: (id: string) => void;
  commitRename: (title: string) => Promise<void>;
  cancelRename: () => void;
  updateNode: (id: string, patch: NodePatch) => Promise<void>;
  convertToFolder: (id: string) => Promise<void>;
  addLink: (id: string, link: NodeLink) => Promise<void>;
  removeLink: (id: string, index: number) => Promise<void>;
  moveNode: (id: string, target: MoveTarget) => Promise<boolean>;
  trashNode: (id: string) => Promise<void>;
  restoreTrash: (trashId: string, target: MoveTarget) => Promise<boolean>;
  purge: (trashId: string) => Promise<void>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  clearHistory: () => Promise<void>;

  // 资料
  /** 只把文件复制进主题目录，不登记；登记在“未登记”里确认。 */
  addFiles: (topicId: string, paths: string[]) => Promise<AddResourcesResult | null>;
  resolveConflict: (keepBoth: boolean) => Promise<void>;
  updateItem: (topicId: string, itemId: string, patch: ItemPatch) => Promise<void>;
  removeItem: (topicId: string, itemId: string) => Promise<void>;
  /** 确认登记一条未登记条目，必须带人工摘要。 */
  registerItem: (topicId: string, input: RegisterItemInput) => Promise<void>;
  addExternal: (topicId: string, input: { path: string; title?: string }) => Promise<void>;
  addReference: (topicId: string, targetItemId: string) => Promise<void>;
  relink: (topicId: string, itemId: string, candidateRel: string) => Promise<void>;
  loadCandidates: (topicId: string, itemId: string) => Promise<string[]>;
  listTree: (topicId: string, itemId: string, subPath: string) => Promise<{ entries: import('./types').TreeEntry[]; truncated: boolean }>;
  openItemPreview: (topicId: string, itemId: string) => Promise<void>;
  openTreeFilePreview: (topicId: string, itemId: string, relPath: string) => Promise<void>;
  /** 预览尚未登记的文件（绝对路径）。 */
  openPathPreview: (topicId: string, name: string, abs: string) => Promise<void>;
  closePreview: () => void;
  recordLocator: (text: string) => Promise<void>;
  setFocusItem: (target: { topicId: string; itemId: string } | null) => void;
  setItemFilter: (f: ItemFilter) => void;

  // 修复
  resolveFolder: (nodeId: string, relDir: string) => Promise<void>;
  createMissingFolder: (nodeId: string) => Promise<void>;
  repairTrashManifest: (nodeId: string) => Promise<void>;

  // 杂项
  setDrag: (drag: DragState | null) => void;
  setDialog: (dialog: DialogState | null) => void;
  setMenu: (menu: MenuState | null) => void;
  toast: (kind: Toast['kind'], text: string, action?: Toast['action']) => void;
  dismissToast: (id: number) => void;
}

const DEFAULT_RIGHT_WIDTH = 400;
const MIN_RIGHT_WIDTH = 300;
const MAX_RIGHT_WIDTH = 760;

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

let toastSeq = 0;
let saveTimer: ReturnType<typeof setTimeout> | null = null;

function viewOf(s: KbState): ViewState | null {
  if (!s.snapshot || !s.focusId) return null;
  return {
    v: 1,
    focusId: s.focusId,
    selectedId: s.selectedId,
    collapsed: s.collapsed,
    pan: s.pan,
    zoom: s.zoom,
    rightWidth: s.rightWidth,
    trashOpen: s.trashOpen,
  };
}

function scheduleSave(): void {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    const view = viewOf(useKb.getState());
    if (view) void kb.saveView(view).catch(() => undefined);
  }, 500);
}

function flushSave(): void {
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  const view = viewOf(useKb.getState());
  if (view) void kb.saveView(view).catch(() => undefined);
}

const EMPTY_PAN = { x: 0, y: 0 };

export const useKb = create<KbState>()((set, get) => {
  const relayout = (): void => {
    const s = get();
    if (!s.index || !s.focusId) return;
    const focus = s.index.byId.get(s.focusId);
    if (!focus) return;
    let origin = { x: 0, y: 0 };
    if (focus.placement.kind === 'free') {
      origin = { x: focus.placement.x, y: focus.placement.y };
    } else {
      const p = s.world?.byId.get(s.focusId);
      if (p) origin = { x: p.box.x + p.box.w / 2, y: p.box.y + p.box.h / 2 };
    }
    set({ layout: computeLayout(s.index, { focusId: s.focusId, collapsed: s.collapsed, draft: s.draft, free: true, origin }) });
  };

  const sync = async (): Promise<void> => {
    get().applySnapshot(await kb.getSnapshot());
  };

  const ensureInView = (id: string): void => {
    const s = get();
    const p = s.layout?.byId.get(id);
    if (!p || s.canvasSize.w === 0) return;
    const cx = p.box.x + p.box.w / 2;
    const cy = p.box.y + p.box.h / 2;
    const sx = s.canvasSize.w / 2 + s.pan.x + cx * s.zoom;
    const sy = s.canvasSize.h / 2 + s.pan.y + cy * s.zoom;
    const m = 56;
    if (sx < m || sx > s.canvasSize.w - m || sy < m || sy > s.canvasSize.h - m) {
      set({ pan: { x: -cx * s.zoom, y: -cy * s.zoom } });
      scheduleSave();
    }
  };

  const enter = (res: OpenResult): void => {
    flushSave();
    set({
      draft: null,
      renamingId: null,
      preview: null,
      focusItem: null,
      dialog: null,
      menu: null,
      drag: null,
      trashExpanded: {},
      searchOpen: false,
      healthOpen: false,
      itemFilter: 'all',
      recoveryNote: res.recoveryNote,
    });
    get().applySnapshot(res.snapshot);
    get().applyOpenInfo(res);
    void kb
      .recentLibraries()
      .then((recent) => set({ recent }))
      .catch(() => undefined);
  };

  /** 撤销或重做之后，把结果带到用户眼前。 */
  const afterHistory = (nodeId: string | undefined): void => {
    const s = get();
    if (!nodeId || !s.index || !s.index.byId.has(nodeId)) {
      set({ selectedId: s.focusId, preview: null });
      return;
    }
    if (s.index.branch.get(nodeId)?.kind === 'trash') {
      set({ selectedId: s.focusId, preview: null });
      return;
    }
    get().reveal(nodeId);
  };

  const fail = (e: unknown): void => {
    get().toast('error', errMsg(e));
  };

  return {
    phase: 'boot',
    snapshot: null,
    index: null,
    world: null,
    layout: null,
    recent: [],
    recoveryNote: null,

    focusId: null,
    selectedId: null,
    collapsed: [],
    pan: EMPTY_PAN,
    zoom: 1,
    canvasSize: { w: 0, h: 0 },
    needsFit: false,

    draft: null,
    renamingId: null,
    rightWidth: DEFAULT_RIGHT_WIDTH,
    trashOpen: false,
    trashExpanded: {},
    searchOpen: false,
    healthOpen: false,
    preview: null,
    focusItem: null,
    itemFilter: 'all',
    drag: null,
    toasts: [],
    dialog: null,
    menu: null,

    // ---------- 库 ----------

    boot: async () => {
      try {
        get().applySnapshot(await kb.getSnapshot());
        get().applyOpenInfo(await kb.loadView());
      } catch {
        set({ phase: 'welcome' });
      }
      try {
        set({ recent: await kb.recentLibraries() });
      } catch {
        /* 最近列表读取失败不影响使用 */
      }
    },

    newLibrary: async () => {
      try {
        const dir = await kb.pickNewLibraryDir();
        if (!dir) return;
        enter(await kb.createLibrary(dir));
      } catch (e) {
        fail(e);
      }
    },

    openLibrary: async () => {
      try {
        const dir = await kb.pickOpenLibraryDir();
        if (!dir) return;
        enter(await kb.openLibrary(dir));
      } catch (e) {
        fail(e);
      }
    },

    openLibraryDir: async (dir) => {
      try {
        enter(await kb.openLibrary(dir));
      } catch (e) {
        fail(e);
      }
    },

    closeLibrary: async () => {
      flushSave();
      try {
        await kb.closeLibrary();
      } catch (e) {
        fail(e);
      }
      set({
        phase: 'welcome',
        snapshot: null,
        index: null,
        world: null,
        layout: null,
        focusId: null,
        selectedId: null,
        collapsed: [],
        draft: null,
        renamingId: null,
        preview: null,
        dialog: null,
        menu: null,
        drag: null,
        trashOpen: false,
        searchOpen: false,
        healthOpen: false,
        recoveryNote: null,
      });
      try {
        set({ recent: await kb.recentLibraries() });
      } catch {
        /* 忽略 */
      }
    },

    applySnapshot: (snapshot) => {
      const index = buildIndex(snapshot);
      const world = computeLayout(index, { focusId: snapshot.rootNodeId, collapsed: defaultCollapsed(index, snapshot.rootNodeId) });
      const s = get();
      const usable = (id: string | null): id is string => !!id && index.byId.has(id) && index.branch.get(id)?.kind !== 'trash';
      const focusId = usable(s.focusId) ? s.focusId : snapshot.rootNodeId;
      const selectedId = s.selectedId && index.byId.has(s.selectedId) ? s.selectedId : focusId;
      const collapsed = s.collapsed.filter((c) => index.byId.has(c));
      const draftOk = s.draft && index.byId.has(s.draft.parentId) && index.branch.get(s.draft.parentId)?.kind !== 'trash';
      const preview = s.preview && index.byId.has(s.preview.topicId) ? s.preview : null;
      const focusItem = s.focusItem && index.itemOwner.has(s.focusItem.itemId) ? s.focusItem : null;
      set({
        phase: 'library',
        snapshot,
        index,
        world,
        focusId,
        selectedId,
        collapsed,
        draft: draftOk ? s.draft : null,
        preview,
        focusItem,
      });
      relayout();
    },

    applyOpenInfo: (info) => {
      const s = get();
      const index = s.index;
      if (!index) return;
      const rootId = index.snapshot.rootNodeId;
      const v = (info.view ?? null) as Partial<ViewState> | null;
      let focusId = rootId;
      let selectedId: string = rootId;
      let collapsed = defaultCollapsed(index, rootId);
      let pan = EMPTY_PAN;
      let zoom = 1;
      let rightWidth = DEFAULT_RIGHT_WIDTH;
      let trashOpen = false;
      if (v && v.v === 1) {
        const okFocus = typeof v.focusId === 'string' && index.byId.has(v.focusId) && index.branch.get(v.focusId)?.kind !== 'trash';
        if (okFocus) focusId = v.focusId as string;
        if (Array.isArray(v.collapsed)) {
          const saved = v.collapsed.filter((c): c is string => typeof c === 'string' && index.byId.has(c) && isWithin(index, c, focusId));
          if (okFocus && saved.length) collapsed = saved;
        }
        if (typeof v.selectedId === 'string' && index.byId.has(v.selectedId)) selectedId = v.selectedId;
        else selectedId = focusId;
        if (v.pan && Number.isFinite(v.pan.x) && Number.isFinite(v.pan.y)) pan = { x: v.pan.x, y: v.pan.y };
        if (typeof v.zoom === 'number' && Number.isFinite(v.zoom)) zoom = clamp(v.zoom, MIN_ZOOM, MAX_ZOOM);
        if (typeof v.rightWidth === 'number' && Number.isFinite(v.rightWidth)) rightWidth = clamp(v.rightWidth, MIN_RIGHT_WIDTH, MAX_RIGHT_WIDTH);
        trashOpen = v.trashOpen === true;
      }
      const needsFit = !(v && v.v === 1 && v.pan && Number.isFinite(v.pan.x) && Number.isFinite(v.pan.y) && typeof v.zoom === 'number' && Number.isFinite(v.zoom));
      set({ focusId, selectedId, collapsed, pan, zoom, rightWidth, trashOpen, recoveryNote: info.recoveryNote, needsFit });
      relayout();
      if (needsFit && get().canvasSize.w > 0) {
        set({ needsFit: false });
        get().fitView();
      }
    },

    refresh: async () => {
      try {
        await kb.refresh();
        await sync();
      } catch (e) {
        fail(e);
      }
    },

    forgetRecent: async (dir) => {
      try {
        await kb.forgetRecent(dir);
        set({ recent: await kb.recentLibraries() });
      } catch (e) {
        fail(e);
      }
    },

    // ---------- 视图 ----------

    focus: (id) => {
      const s = get();
      if (!s.index || !s.index.byId.has(id) || s.index.branch.get(id)?.kind === 'trash') return;
      set({
        focusId: id,
        selectedId: id,
        collapsed: defaultCollapsed(s.index, id),
        pan: EMPTY_PAN,
        draft: null,
        renamingId: null,
        preview: null,
        focusItem: null,
        menu: null,
      });
      relayout();
      scheduleSave();
    },

    select: (id) => {
      const s = get();
      if (!s.index || !s.index.byId.has(id)) return;
      const sameTopic = s.preview && s.preview.topicId === id;
      set({ selectedId: id, preview: sameTopic ? s.preview : null, focusItem: null, menu: null });
      scheduleSave();
    },

    reveal: (id) => {
      const s = get();
      const index = s.index;
      if (!index || !index.byId.has(id)) return;
      const branch = index.branch.get(id);
      if (branch?.kind === 'trash') {
        const expanded = { ...s.trashExpanded };
        for (const a of ancestorsOf(index, id)) expanded[a] = true;
        set({ trashOpen: true, selectedId: id, trashExpanded: expanded, preview: null, focusItem: null, menu: null });
        scheduleSave();
        return;
      }
      const chain = new Set(ancestorsOf(index, id));
      let focusId = s.focusId as string;
      let collapsed = s.collapsed;
      let pan = s.pan;
      if (focusId && isWithin(index, id, focusId)) {
        collapsed = collapsed.filter((c) => !chain.has(c));
      } else if (branch?.kind === 'free') {
        collapsed = collapsed.filter((c) => !chain.has(c));
      } else {
        focusId = index.parent.get(id) ?? id;
        collapsed = defaultCollapsed(index, focusId);
        pan = EMPTY_PAN;
      }
      set({ focusId, selectedId: id, collapsed, pan, draft: null, renamingId: null, preview: null, focusItem: null, menu: null });
      relayout();
      ensureInView(id);
      scheduleSave();
    },

    goUp: () => {
      const s = get();
      if (!s.index || !s.focusId) return;
      const parentId = s.index.parent.get(s.focusId);
      if (parentId === undefined || s.index.branch.get(parentId)?.kind === 'trash') return;
      get().focus(parentId);
    },

    goOverview: () => {
      const s = get();
      if (s.snapshot) get().focus(s.snapshot.rootNodeId);
    },

    toggleCollapse: (id) => {
      const s = get();
      if (!s.index || id === s.focusId) return;
      const has = s.collapsed.includes(id);
      set({ collapsed: has ? s.collapsed.filter((c) => c !== id) : [...s.collapsed, id], draft: s.draft && s.draft.parentId === id && !has ? null : s.draft });
      relayout();
      scheduleSave();
    },

    expand: (id) => {
      const s = get();
      if (!s.collapsed.includes(id)) return;
      set({ collapsed: s.collapsed.filter((c) => c !== id) });
      relayout();
      scheduleSave();
    },

    setPan: (pan) => {
      set({ pan });
      scheduleSave();
    },

    setZoom: (zoom, anchor) => {
      const s = get();
      const z = clamp(zoom, MIN_ZOOM, MAX_ZOOM);
      if (!anchor) {
        set({ zoom: z });
      } else {
        const wx = (anchor.x - s.canvasSize.w / 2 - s.pan.x) / s.zoom;
        const wy = (anchor.y - s.canvasSize.h / 2 - s.pan.y) / s.zoom;
        set({ zoom: z, pan: { x: anchor.x - s.canvasSize.w / 2 - wx * z, y: anchor.y - s.canvasSize.h / 2 - wy * z } });
      }
      scheduleSave();
    },

    fitView: () => {
      const s = get();
      const b = s.layout?.bounds;
      if (!b || s.canvasSize.w === 0 || b.w === 0 || b.h === 0) {
        set({ zoom: 1, pan: EMPTY_PAN });
        return;
      }
      const pad = 72;
      const z = clamp(Math.min((s.canvasSize.w - pad * 2) / b.w, (s.canvasSize.h - pad * 2) / b.h), MIN_ZOOM, 1.25);
      set({ zoom: z, pan: { x: -(b.x + b.w / 2) * z, y: -(b.y + b.h / 2) * z } });
      scheduleSave();
    },

    setCanvasSize: (w, h) => {
      set({ canvasSize: { w, h } });
      if (get().needsFit && w > 0 && h > 0) {
        set({ needsFit: false });
        get().fitView();
      }
    },
    setRightWidth: (w) => {
      set({ rightWidth: clamp(w, MIN_RIGHT_WIDTH, MAX_RIGHT_WIDTH) });
      scheduleSave();
    },
    setTrashOpen: (open) => {
      set({ trashOpen: open });
      scheduleSave();
    },
    toggleTrashNode: (id) => {
      const s = get();
      const isBlockRoot = s.snapshot?.trash.some((m) => m.branchRootId === id) ?? false;
      const open = isBlockRoot ? s.trashExpanded[id] !== false : s.trashExpanded[id] === true;
      set({ trashExpanded: { ...s.trashExpanded, [id]: !open } });
    },
    setSearchOpen: (open) => set({ searchOpen: open }),
    setHealthOpen: (open) => set({ healthOpen: open }),

    // ---------- 主题编辑 ----------

    startDraft: (mode) => {
      const s = get();
      const index = s.index;
      if (!index) return;
      const sel = s.selectedId ? index.byId.get(s.selectedId) : undefined;
      if (!sel || index.branch.get(sel.id)?.kind === 'trash') {
        s.toast('info', '请先在画布上选中一个主题');
        return;
      }
      let parentId = sel.id;
      let afterId: string | null = null;
      let storageType: 'folder' | 'text' = 'folder';
      if (mode === 'text-child') {
        storageType = 'text';
      } else if (mode === 'sibling') {
        const p = index.parent.get(sel.id);
        if (p !== undefined) {
          parentId = p;
          afterId = sel.id;
          storageType = sel.storageType;
        }
      }
      const parent = index.byId.get(parentId);
      const kind = parent && parent.placement.kind === 'root' ? '方向' : '';
      set({
        draft: { parentId, afterId, storageType, kind },
        collapsed: s.collapsed.filter((c) => c !== parentId),
        renamingId: null,
        menu: null,
      });
      relayout();
      // 真实上级不在当前视图里（例如在局部中心新增同级）时，先切到能看见新主题的视图。
      if (!get().layout?.byId.has(DRAFT_ID)) {
        get().focus(parentId);
        relayout();
      }
      ensureInView(DRAFT_ID);
    },

    commitDraft: async (title, then) => {
      const s = get();
      const draft = s.draft;
      const t = title.trim();
      if (!draft) return;
      if (!t) {
        get().cancelDraft();
        return;
      }
      set({ draft: null });
      relayout();
      try {
        const res = await kb.addNode({ parentId: draft.parentId, afterId: draft.afterId, title: t, storageType: draft.storageType, kind: draft.kind });
        await sync();
        const nodeId = (res as { node?: { id?: string } })?.node?.id;
        if (nodeId) get().reveal(nodeId);
        if (then === 'child') get().startDraft('child');
        else if (then === 'sibling') get().startDraft('sibling');
      } catch (e) {
        fail(e);
      }
    },

    cancelDraft: () => {
      set({ draft: null });
      relayout();
    },

    startRename: (id) => {
      const s = get();
      if (!s.index || !s.index.byId.has(id)) return;
      set({ renamingId: id, draft: null, menu: null });
    },

    commitRename: async (title) => {
      const s = get();
      const id = s.renamingId;
      if (!id) return;
      const t = title.trim();
      const node = s.index?.byId.get(id);
      set({ renamingId: null });
      if (!node || !t || t === node.title) return;
      try {
        await kb.updateNode(id, { title: t });
        await sync();
      } catch (e) {
        fail(e);
      }
    },

    cancelRename: () => set({ renamingId: null }),

    updateNode: async (id, patch) => {
      try {
        await kb.updateNode(id, patch);
        await sync();
      } catch (e) {
        fail(e);
        throw e;
      }
    },

    convertToFolder: async (id) => {
      try {
        await kb.convertToFolder(id);
        await sync();
        get().toast('success', '已建立资料目录');
      } catch (e) {
        fail(e);
      }
    },

    addLink: async (id, link) => {
      try {
        await kb.addLink(id, link);
        await sync();
      } catch (e) {
        fail(e);
        throw e;
      }
    },

    removeLink: async (id, index) => {
      try {
        await kb.removeLink(id, index);
        await sync();
      } catch (e) {
        fail(e);
      }
    },

    moveNode: async (id, target) => {
      try {
        await kb.move(id, target);
        await sync();
        get().reveal(id);
        return true;
      } catch (e) {
        fail(e);
        return false;
      }
    },

    trashNode: async (id) => {
      const s = get();
      const index = s.index;
      const node = index?.byId.get(id);
      if (!index || !node) return;
      if (node.placement.kind === 'root') {
        s.toast('info', '总根受保护，不能删除');
        return;
      }
      if (index.branch.get(id)?.kind === 'trash') return;
      try {
        const res = (await kb.trash(id)) as { topicCount: number; folderCount: number };
        await sync();
        const after = get();
        if (after.selectedId && after.index && !after.index.byId.has(after.selectedId)) after.select(after.focusId as string);
        else if (after.selectedId && after.index?.branch.get(after.selectedId)?.kind === 'trash') set({ selectedId: after.focusId, preview: null });
        get().toast('info', '已移入回收站：' + res.topicCount + ' 个主题，' + res.folderCount + ' 个资料目录。按 Ctrl+Z 可撤销。', {
          label: '撤销',
          run: () => void get().undo(),
        });
      } catch (e) {
        fail(e);
      }
    },

    restoreTrash: async (trashId, target) => {
      try {
        const res = (await kb.restore(trashId, target)) as { nodeId: string };
        await sync();
        get().reveal(res.nodeId);
        get().toast('success', '已从回收站取回');
        return true;
      } catch (e) {
        fail(e);
        return false;
      }
    },

    purge: async (trashId) => {
      try {
        const res = (await kb.purge(trashId)) as { removedNodes: number; removedFolders: number };
        await sync();
        set({ dialog: null });
        get().toast('success', '已永久删除：' + res.removedNodes + ' 个主题，' + res.removedFolders + ' 个资料目录');
      } catch (e) {
        fail(e);
        throw e;
      }
    },

    undo: async () => {
      const s = get();
      if (!s.snapshot) return;
      if (s.draft || s.renamingId) return;
      try {
        const res = await kb.undo();
        await sync();
        if (res.applied) {
          get().toast('info', res.degraded ? res.message ?? '已撤销' : '已撤销：' + (res.label ?? ''));
          afterHistory(res.nodeId);
        } else {
          get().toast('info', res.message ?? '没有可撤销的操作');
        }
      } catch (e) {
        fail(e);
      }
    },

    redo: async () => {
      const s = get();
      if (!s.snapshot || s.draft || s.renamingId) return;
      try {
        const res = await kb.redo();
        await sync();
        if (res.applied) {
          get().toast('info', '已重做：' + (res.label ?? ''));
          afterHistory(res.nodeId);
        } else {
          get().toast('info', res.message ?? '没有可重做的操作');
        }
      } catch (e) {
        fail(e);
      }
    },

    clearHistory: async () => {
      try {
        await kb.clearHistory();
        await sync();
        get().toast('info', '已清空本机撤销历史');
      } catch (e) {
        fail(e);
      }
    },

    // ---------- 资料 ----------

    addFiles: async (topicId, paths) => {
      if (!paths.length) return null;
      try {
        const res = await kb.addResources(topicId, { paths });
        await sync();
        if (res.added.length) {
          get().toast('success', '已复制 ' + res.added.length + ' 项到主题目录，写完人工摘要后在“未登记”里确认登记');
          set({ itemFilter: 'unregistered' });
        }
        if (res.skippedExisting.length) {
          get().toast('info', '已在主题目录中：' + res.skippedExisting.slice(0, 4).join('、') + (res.skippedExisting.length > 4 ? ' 等' : '') + '。可在“未登记”里确认登记。');
        }
        if (res.skippedHeavy.length) get().toast('info', '已跳过依赖或构建目录：' + res.skippedHeavy.slice(0, 4).join('、') + (res.skippedHeavy.length > 4 ? ' 等' : ''));
        if (res.skippedLinks) get().toast('info', '已跳过 ' + res.skippedLinks + ' 个符号链接');
        for (const msg of res.errors) get().toast('error', msg);
        if (res.conflicts.length) set({ dialog: { kind: 'conflict', topicId, paths, conflicts: res.conflicts } });
        return res;
      } catch (e) {
        fail(e);
        return null;
      }
    },

    resolveConflict: async (keepBoth) => {
      const d = get().dialog;
      set({ dialog: null });
      if (!d || d.kind !== 'conflict' || !keepBoth) return;
      try {
        const res = await kb.addResources(d.topicId, { paths: d.paths, onConflict: 'keep-both' });
        await sync();
        if (res.added.length) {
          get().toast('success', '已保留两份，新增 ' + res.added.length + ' 项，写完人工摘要后在“未登记”里确认登记');
          set({ itemFilter: 'unregistered' });
        }
      } catch (e) {
        fail(e);
      }
    },

    updateItem: async (topicId, itemId, patch) => {
      try {
        await kb.updateItem(topicId, itemId, patch);
        await sync();
      } catch (e) {
        fail(e);
        throw e;
      }
    },

    removeItem: async (topicId, itemId) => {
      try {
        await kb.removeItem(topicId, itemId);
        await sync();
        const s = get();
        if (s.preview && s.preview.itemId === itemId) set({ preview: null });
        get().toast('info', '已移除登记，文件仍在主题目录中，可在“未登记”里重新登记');
      } catch (e) {
        fail(e);
      }
    },

    registerItem: async (topicId, input) => {
      try {
        const res = (await kb.registerItem(topicId, input)) as { itemId?: string } | null;
        await sync();
        const itemId = res?.itemId;
        if (itemId) set({ focusItem: { topicId, itemId }, itemFilter: 'all' });
        get().toast('success', '已登记「' + (input.title?.trim() || input.path) + '」');
      } catch (e) {
        fail(e);
        throw e;
      }
    },

    addExternal: async (topicId, input) => {
      try {
        await kb.addExternal(topicId, input);
        await sync();
      } catch (e) {
        fail(e);
        throw e;
      }
    },

    addReference: async (topicId, targetItemId) => {
      try {
        await kb.addReference(topicId, targetItemId);
        await sync();
      } catch (e) {
        fail(e);
        throw e;
      }
    },

    relink: async (topicId, itemId, candidateRel) => {
      try {
        await kb.relink(topicId, itemId, candidateRel);
        await sync();
        get().toast('success', '已重新定位，摘要和备注保持不变');
      } catch (e) {
        fail(e);
      }
    },

    loadCandidates: async (topicId, itemId) => {
      try {
        return await kb.candidates(topicId, itemId);
      } catch (e) {
        fail(e);
        return [];
      }
    },

    listTree: async (topicId, itemId, subPath) => {
      return kb.listTree(topicId, itemId, subPath);
    },

    openItemPreview: async (topicId, itemId) => {
      const s = get();
      const item = s.snapshot?.catalogs[topicId]?.items.find((it) => it.id === itemId);
      if (!item) return;
      try {
        if (item.kind === 'external' && /^https?:\/\//i.test(item.path)) {
          set({ preview: { topicId, itemId, name: item.title, abs: null, url: item.path, locator: null } });
          return;
        }
        const abs = s.snapshot?.itemStatus[itemId]?.resolvedPath;
        if (!abs) {
          s.toast('info', '文件不存在，无法预览');
          return;
        }
        set({ preview: { topicId, itemId, name: item.title, abs, url: await kb.previewUrl(abs), locator: locatorKind(abs) } });
      } catch (e) {
        fail(e);
      }
    },

    openTreeFilePreview: async (topicId, itemId, relPath) => {
      const s = get();
      const baseAbs = s.snapshot?.itemStatus[itemId]?.resolvedPath;
      if (!baseAbs) return;
      const abs = baseAbs.replace(/[\\/]+$/, '') + '/' + relPath;
      try {
        set({ preview: { topicId, itemId, name: relPath.split('/').pop() ?? relPath, abs, url: await kb.previewUrl(abs), locator: locatorKind(abs) } });
      } catch (e) {
        fail(e);
      }
    },

    openPathPreview: async (topicId, name, abs) => {
      try {
        set({ preview: { topicId, itemId: null, name, abs, url: await kb.previewUrl(abs), locator: locatorKind(abs) } });
      } catch (e) {
        fail(e);
      }
    },

    closePreview: () => set({ preview: null }),

    recordLocator: async (text) => {
      const s = get();
      const p = s.preview;
      if (!p || !p.itemId) return;
      const item = s.snapshot?.catalogs[p.topicId]?.items.find((it) => it.id === p.itemId);
      if (!item) return;
      try {
        await kb.updateItem(p.topicId, p.itemId, { source: { ...(item.source ?? {}), locator: text } });
        await sync();
        get().toast('success', '已记入出处定位：' + text);
      } catch (e) {
        fail(e);
      }
    },

    setFocusItem: (target) => set({ focusItem: target }),
    setItemFilter: (f) => set({ itemFilter: f }),

    // ---------- 修复 ----------

    resolveFolder: async (nodeId, relDir) => {
      try {
        await kb.resolveFolder(nodeId, relDir);
        await sync();
        get().toast('success', '已重新关联目录');
      } catch (e) {
        fail(e);
      }
    },

    createMissingFolder: async (nodeId) => {
      try {
        await kb.createMissingFolder(nodeId);
        await sync();
        get().toast('success', '已新建主题目录');
      } catch (e) {
        fail(e);
      }
    },

    repairTrashManifest: async (nodeId) => {
      try {
        await kb.repairTrashManifest(nodeId);
        await sync();
        get().toast('success', '已补建回收清单');
      } catch (e) {
        fail(e);
      }
    },

    // ---------- 杂项 ----------

    setDrag: (drag) => set({ drag }),
    setDialog: (dialog) => set({ dialog }),
    setMenu: (menu) => set({ menu }),
    toast: (kind, text, action) => {
      const id = ++toastSeq;
      set((s) => ({ toasts: [...s.toasts.slice(-4), { id, kind, text, action }] }));
    },
    dismissToast: (id) => set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) })),
  };
});

/** 预览时能顺手记下页码或时间点的文件类型。 */
function locatorKind(abs: string): 'page' | 'time' | null {
  const ext = abs.split('.').pop()?.toLowerCase() ?? '';
  if (ext === 'pdf') return 'page';
  if (['mp4', 'webm', 'mov', 'mp3', 'wav', 'm4a', 'ogg', 'flac'].includes(ext)) return 'time';
  return null;
}
