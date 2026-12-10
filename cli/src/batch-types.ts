// 写入批次 v1 的数据结构，以及预览要读出的改动与令牌。

import type { LinkType, ResourceSource } from '../../electron/core/types';

export const BATCH_OPS = ['topic.create', 'resource.addFile', 'resource.addExternal', 'link.add'] as const;

/** 实体指针：已有 ID 或批内别名，二者只能写一个。 */
export interface Pointer {
  id?: string;
  ref?: string;
}

export interface TopicCreateOp {
  op: 'topic.create';
  ref: string;
  parent: Pointer;
  title: string;
  storageType: 'folder' | 'text';
  kind: string;
  aliases?: string[];
}

export interface ResourceAddFileOp {
  op: 'resource.addFile';
  ref: string;
  topic: Pointer;
  sourcePath: string;
  title: string;
  /** 导读与结论文件可省略。 */
  aiSummary?: string;
  source?: ResourceSource;
}

export interface ResourceAddExternalOp {
  op: 'resource.addExternal';
  ref: string;
  topic: Pointer;
  url: string;
  title: string;
  aiSummary: string;
  source?: ResourceSource;
}

export interface LinkAddOp {
  op: 'link.add';
  from: Pointer;
  to: Pointer;
  type: LinkType;
  evidence?: Pointer;
  locator?: string;
  note?: string;
}

export type BatchOp = TopicCreateOp | ResourceAddFileOp | ResourceAddExternalOp | LinkAddOp;

export interface Batch {
  schemaVersion: number;
  batchId: string;
  libraryId: string;
  baseRevision: string;
  taskId: string;
  operations: BatchOp[];
}

export interface ChangeCreateTopic {
  opIndex: number;
  op: 'topic.create';
  action: 'create-topic';
  ref: string;
  nodeId: string;
  parentId: string;
  parentTitle: string;
  title: string;
  kind: string;
  storageType: 'folder' | 'text';
  /** 目标目录（相对库根）；纯文字主题为 null。 */
  folder: string | null;
  createsDirectory: boolean;
  aliases: string[];
}

export interface ChangeAddFile {
  opIndex: number;
  op: 'resource.addFile';
  action: 'add-file';
  ref: string;
  itemId: string;
  topicId: string;
  topicTitle: string;
  sourcePath: string;
  sourceResolved: string;
  /** 目标位置（相对库根）。 */
  destPath: string;
  destName: string;
  title: string;
  bytes: number;
  fingerprint: string;
  isGuide: boolean;
  hasAiSummary: boolean;
  humanSummary: null;
}

export interface ChangeAddExternal {
  opIndex: number;
  op: 'resource.addExternal';
  action: 'add-external';
  ref: string;
  itemId: string;
  topicId: string;
  topicTitle: string;
  url: string;
  title: string;
  hasAiSummary: boolean;
  humanSummary: null;
}

export interface ChangeAddLink {
  opIndex: number;
  op: 'link.add';
  action: 'add-link';
  fromId: string;
  fromTitle: string;
  toId: string;
  toTitle: string;
  type: LinkType;
  label: string;
  /** 方向说明，固定为「起点 → 终点」。 */
  direction: string;
  evidenceResourceId: string | null;
  evidenceTitle: string | null;
  locator: string | null;
  note: string | null;
}

export type Change = ChangeCreateTopic | ChangeAddFile | ChangeAddExternal | ChangeAddLink;

export interface SourceInfo {
  /** 批次里写的相对路径。 */
  sourcePath: string;
  /** 解析后的绝对路径。 */
  resolved: string;
  size: number;
  fingerprint: string;
}

export interface GuideStatus {
  topicId: string;
  topicTitle: string;
  guideItemId: string;
  source: 'batch' | 'library';
  needsUpdate: boolean;
  uncoveredItemIds: string[];
}

/** 预览令牌绑定的内容：库根、库 ID、修订、目录现状、批次内容、源文件指纹与计划。 */
export interface TokenPayload {
  v: 1;
  root: string;
  libraryId: string;
  revision: string;
  scan: string;
  batchHash: string;
  planHash: string;
  sources: Record<string, string>;
}
