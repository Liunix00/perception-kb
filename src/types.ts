
// 界面层用到的数据契约。与主进程共用同一份类型定义，避免两边各写一套。

export type {
  CatalogDoc,
  HistoryInfo,
  ItemStatus,
  LinkType,
  MapDoc,
  MoveTarget,
  NodeLink,
  NodeRecord,
  Placement,
  Problem,
  ProblemCode,
  ProblemSeverity,
  ProjectRoles,
  ResourceItem,
  ResourceKind,
  ResourceSource,
  Snapshot,
  TrashManifest,
  UnregisteredEntry,
} from '../electron/core/types';
export { LINK_LABELS, LINK_TYPES } from '../electron/core/types';

import type { ProjectRoles, ResourceItem, ResourceKind, ResourceSource, Snapshot } from '../electron/core/types';

/** 打开知识库时主进程一并返回的结果。 */
export interface OpenResult {
  snapshot: Snapshot;
  view: unknown;
  recoveryNote: string | null;
}

export interface RecentEntry {
  dir: string;
  name: string;
  lastOpened: string;
}

export interface UndoResult {
  applied: boolean;
  label: string | null;
  skipped: number;
  message?: string;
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

/** 确认登记一条未登记条目时要写的内容。 */
export interface RegisterItemInput {
  path: string;
  humanSummary: string;
  title?: string;
  notes?: string | null;
  source?: ResourceSource | null;
  kind?: 'file' | 'project' | 'folder';
  entryPoint?: string | null;
  project?: ProjectRoles | null;
}

export interface NodePatch {
  title?: string;
  aliases?: string[];
  kind?: string;
  note?: string;
}

export interface ItemPatch {
  title?: string;
  /** 仅外部资源可改。 */
  path?: string;
  humanSummary?: string | null;
  notes?: string | null;
  aiSummary?: string | null;
  source?: ResourceSource | null;
  entryPoint?: string | null;
  project?: ProjectRoles | null;
  kind?: 'file' | 'project' | 'folder';
}

/** 本机视图状态（存在库的 .local/view.json，不随 Git 交接）。 */
export interface ViewState {
  v: 1;
  focusId: string;
  selectedId: string | null;
  collapsed: string[];
  pan: { x: number; y: number };
  zoom: number;
  rightWidth: number;
  trashOpen: boolean;
}
