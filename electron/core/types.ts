
// 数据契约：与设计文档第 7 节一致。
// 库内路径统一使用 '/' 分隔的相对路径；数据文件为 UTF-8。

export const FORMAT_VERSION = 1;

/** 主题唯一的当前位置。 */
export type Placement =
  | { kind: 'root' }
  | { kind: 'child'; parentId: string; order: number }
  | { kind: 'free'; x: number; y: number }
  | { kind: 'trash'; trashId: string };

export const LINK_TYPES = ['requires', 'uses', 'improvesOn', 'appliedIn', 'related'] as const;
export type LinkType = (typeof LINK_TYPES)[number];

export const LINK_LABELS: Record<LinkType, string> = {
  requires: '先修',
  uses: '使用',
  improvesOn: '改进',
  appliedIn: '应用于',
  related: '相关',
};

/** 有名称的知识关系。方向以本节点为起点，指向 targetNodeId。 */
export interface NodeLink {
  type: LinkType;
  targetNodeId: string;
  /** 依据的资料（库内资料 ID）。 */
  sourceResourceId?: string | null;
  /** 原文定位：页码、章节或时间点。 */
  locator?: string | null;
  note?: string | null;
}

export interface NodeRecord {
  id: string;
  title: string;
  aliases: string[];
  /** folder：资料主题，有真实目录和资料清单；text：纯文字主题，只有节点记录。 */
  storageType: 'folder' | 'text';
  /** 学习内容的性质，如“方向”“算法”“概念”“问题”。 */
  kind: string;
  placement: Placement;
  /** 相对库根的目录，如 topics/n-zh__张正友标定；纯文字主题为 null。 */
  folder: string | null;
  note: string;
  links: NodeLink[];
  /** 分支色序号：只在作为总根的直接子主题时有意义，后代沿用；缺省时按 ID 顺序分配。 */
  branchColor?: number;
}

export interface MapDoc {
  formatVersion: number;
  libraryId: string;
  rootNodeId: string;
}

export type ResourceKind = 'file' | 'project' | 'folder' | 'reference' | 'external';

export interface ResourceSource {
  url?: string | null;
  locator?: string | null;
  authors?: string | null;
  year?: number | null;
  version?: string | null;
}

/** 工程内由用户指定的角色，均相对工程目录。 */
export interface ProjectRoles {
  readme?: string | null;
  entry?: string | null;
  environment?: string | null;
  sample?: string | null;
}

export interface ResourceItem {
  id: string;
  kind: ResourceKind;
  title: string;
  /** 相对所属主题目录；external 时为 URL 或库外绝对路径。 */
  path: string;
  /** 项目入口，相对项目目录。 */
  entryPoint?: string | null;
  humanSummary: string | null;
  aiSummary: string | null;
  notes: string | null;
  source?: ResourceSource | null;
  /** 旧版本留下的内容指纹；现在不再维护，也不用于判断内容是否变化。 */
  fingerprint?: string | null;
  /** reference：指向的原始资料 ID。 */
  targetResourceId?: string | null;
  /** reference：原始资料所属主题。 */
  originTopicId?: string | null;
  project?: ProjectRoles | null;
}

export interface CatalogDoc {
  formatVersion: number;
  topicId: string;
  items: ResourceItem[];
}

/** 主题目录里尚未登记的条目。派生自磁盘，不写入清单。 */
export interface UnregisteredEntry {
  /** 相对所属主题目录的顶层条目名。 */
  path: string;
  kind: 'file' | 'project' | 'folder';
  title: string;
  isDirectory: boolean;
  size?: number;
  mtime?: number;
  /** 绝对路径。 */
  resolvedPath: string;
}

export interface TrashManifest {
  id: string;
  branchRootId: string;
  previousPlacement: Placement;
  originalPath: string[];
  removedAt: string;
}

export type ProblemSeverity = 'error' | 'warning' | 'info';

export type ProblemCode =
  | 'map-unreadable'
  | 'json-parse'
  | 'schema-invalid'
  | 'duplicate-id'
  | 'missing-root'
  | 'root-invalid'
  | 'missing-parent'
  | 'cycle'
  | 'broken-link'
  | 'link-resource-missing'
  | 'folder-missing'
  | 'folder-ambiguous'
  | 'folder-relocated'
  | 'folder-outside'
  | 'orphan-folder'
  | 'trash-mismatch'
  | 'catalog-missing'
  | 'resource-id-duplicate'
  | 'resource-path-invalid';

export interface ProblemCandidate {
  label: string;
  path: string;
}

/** 库体检发现的问题。error 会阻止对受影响结构的写入。 */
export interface Problem {
  id: string;
  severity: ProblemSeverity;
  code: ProblemCode;
  message: string;
  nodeIds?: string[];
  paths?: string[];
  candidates?: ProblemCandidate[];
}

/** 资料条目在磁盘上的实际状态（不写入清单）。只认名称与类型，不比对内容。 */
export interface ItemStatus {
  exists: boolean;
  isDirectory?: boolean;
  size?: number;
  mtime?: number;
  /** 绝对路径；reference 为原始资料的绝对路径，external 为 URL。 */
  resolvedPath?: string;
  /** reference：解析到的原始资料。 */
  origin?: { topicId: string; itemId: string } | null;
  /** 文件缺失时的候选位置（相对库根）。 */
  candidates?: string[];
}

export interface HistoryInfo {
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
  undoCount: number;
  redoCount: number;
}

/** 发送给界面的整库快照。只含 JSON 文档，不含资料本体。 */
export interface Snapshot {
  rootDir: string;
  libraryId: string;
  rootNodeId: string;
  nodes: NodeRecord[];
  catalogs: Record<string, CatalogDoc>;
  /** 各主题目录里尚未登记的条目（派生，不写盘）。 */
  unregistered: Record<string, UnregisteredEntry[]>;
  trash: TrashManifest[];
  itemStatus: Record<string, ItemStatus>;
  problems: Problem[];
  history: HistoryInfo;
  revision: string;
  readOnly: boolean;
}

export interface FileWrite {
  /** 相对库根。 */
  path: string;
  before: string | null;
  after: string | null;
}

export interface FileCopy {
  src: string;
  /** 相对库根。 */
  dest: string;
}

/** 一笔可撤销的操作。 */
export interface OpEntry {
  id: string;
  type: string;
  label: string;
  at: string;
  writes: FileWrite[];
  copies: FileCopy[];
  /** 复制产生的文件（相对库根），撤销时删除。 */
  created: string[];
  /** 复制产生的目录（相对库根），撤销时在清空后删除。 */
  createdDirs: string[];
  /** 操作涉及的节点 ID。 */
  nodes: string[];
  invalid?: boolean;
  invalidReason?: string;
  meta?: Record<string, unknown>;
}

export interface JournalData {
  version: 1;
  seq: number;
  undo: OpEntry[];
  redo: OpEntry[];
  /** 已记下意图、尚未确认完成的操作。 */
  pending: OpEntry | null;
  pendingDirection: 'forward' | 'backward' | null;
}

export type MoveTarget =
  | { kind: 'child'; parentId: string }
  | { kind: 'before'; siblingId: string }
  | { kind: 'after'; siblingId: string }
  | { kind: 'free'; x: number; y: number };
