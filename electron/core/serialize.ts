
// 写盘时的字段顺序固定，Git diff 才能只看真正变化的内容。
// 读入时未知的字段原样保留，写回时不丢失。

import type { CatalogDoc, NodeLink, NodeRecord, Placement, ResourceItem, ResourceSource, TrashManifest } from './types';

type Extras = Record<string, unknown>;

const NODE_KEYS = ['id', 'title', 'aliases', 'storageType', 'kind', 'placement', 'folder', 'note', 'links', 'branchColor'];
const ITEM_KEYS = [
  'id',
  'kind',
  'title',
  'path',
  'entryPoint',
  'humanSummary',
  'aiSummary',
  'notes',
  'source',
  'fingerprint',
  'targetResourceId',
  'originTopicId',
  'project',
];
const MANIFEST_KEYS = ['id', 'branchRootId', 'previousPlacement', 'originalPath', 'removedAt'];

export function splitExtras(value: object, known: readonly string[]): Extras {
  const out: Extras = {};
  for (const [k, v] of Object.entries(value)) {
    if (!known.includes(k)) out[k] = v;
  }
  return out;
}

export function nodeExtrasOf(value: object): Extras {
  return splitExtras(value, NODE_KEYS);
}

export function itemExtrasOf(value: object): Extras {
  return splitExtras(value, ITEM_KEYS);
}

export function manifestExtrasOf(value: object): Extras {
  return splitExtras(value, MANIFEST_KEYS);
}

function placementOut(p: Placement): Record<string, unknown> {
  switch (p.kind) {
    case 'root':
      return { kind: 'root' };
    case 'child':
      return { kind: 'child', parentId: p.parentId, order: p.order };
    case 'free':
      return { kind: 'free', x: p.x, y: p.y };
    case 'trash':
      return { kind: 'trash', trashId: p.trashId };
  }
}

function linkOut(l: NodeLink): Record<string, unknown> {
  const out: Record<string, unknown> = { type: l.type, targetNodeId: l.targetNodeId };
  if (l.sourceResourceId != null) out.sourceResourceId = l.sourceResourceId;
  if (l.locator != null) out.locator = l.locator;
  if (l.note != null) out.note = l.note;
  return out;
}

export function serializeNode(node: NodeRecord, extras?: Extras): Record<string, unknown> {
  const out: Record<string, unknown> = {
    id: node.id,
    title: node.title,
    aliases: node.aliases,
    storageType: node.storageType,
    kind: node.kind,
    placement: placementOut(node.placement),
    folder: node.folder,
    note: node.note,
    links: node.links.map(linkOut),
  };
  if (node.branchColor != null) out.branchColor = node.branchColor;
  return { ...out, ...(extras ?? {}) };
}

function sourceOut(s: ResourceSource): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (s.url != null) out.url = s.url;
  if (s.locator != null) out.locator = s.locator;
  if (s.authors != null) out.authors = s.authors;
  if (s.year != null) out.year = s.year;
  if (s.version != null) out.version = s.version;
  return out;
}

export function serializeItem(item: ResourceItem, extras?: Extras): Record<string, unknown> {
  const out: Record<string, unknown> = { id: item.id, kind: item.kind, title: item.title, path: item.path };
  if (item.entryPoint != null) out.entryPoint = item.entryPoint;
  out.humanSummary = item.humanSummary;
  out.aiSummary = item.aiSummary;
  out.notes = item.notes;
  if (item.source) out.source = sourceOut(item.source);
  if (item.fingerprint != null) out.fingerprint = item.fingerprint;
  if (item.targetResourceId != null) out.targetResourceId = item.targetResourceId;
  if (item.originTopicId != null) out.originTopicId = item.originTopicId;
  if (item.project) {
    const p: Record<string, unknown> = {};
    if (item.project.readme != null) p.readme = item.project.readme;
    if (item.project.entry != null) p.entry = item.project.entry;
    if (item.project.environment != null) p.environment = item.project.environment;
    if (item.project.sample != null) p.sample = item.project.sample;
    out.project = p;
  }
  return { ...out, ...(extras ?? {}) };
}

export function serializeCatalog(cat: CatalogDoc, extrasOf?: (item: ResourceItem) => Extras | undefined): Record<string, unknown> {
  return {
    formatVersion: cat.formatVersion,
    topicId: cat.topicId,
    items: cat.items.map((it) => serializeItem(it, extrasOf?.(it))),
  };
}

export function serializeManifest(m: TrashManifest, extras?: Extras): Record<string, unknown> {
  const out: Record<string, unknown> = {
    id: m.id,
    branchRootId: m.branchRootId,
    previousPlacement: placementOut(m.previousPlacement),
    originalPath: m.originalPath,
    removedAt: m.removedAt,
  };
  return { ...out, ...(extras ?? {}) };
}

/** 空白和纯空格按未填写处理。 */
export function hasText(value: string | null | undefined): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}
