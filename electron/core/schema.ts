
// JSON Schema：既用于校验库内文件，也随库写入 schema/ 目录，供人和 AI 阅读。
// 新增字段时只放宽，不收紧；未知字段一律保留。

export const mapSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://perception-kb.local/schema/map.schema.json',
  title: '知识库入口 map.json',
  type: 'object',
  required: ['formatVersion', 'libraryId', 'rootNodeId'],
  additionalProperties: true,
  properties: {
    formatVersion: { type: 'integer', minimum: 1 },
    libraryId: { type: 'string', minLength: 1 },
    rootNodeId: { type: 'string', minLength: 1 },
  },
} as const;

const placementDef = {
  oneOf: [
    {
      type: 'object',
      required: ['kind'],
      properties: { kind: { const: 'root' } },
    },
    {
      type: 'object',
      required: ['kind', 'parentId', 'order'],
      properties: {
        kind: { const: 'child' },
        parentId: { type: 'string', minLength: 1 },
        order: { type: 'number' },
      },
    },
    {
      type: 'object',
      required: ['kind', 'x', 'y'],
      properties: {
        kind: { const: 'free' },
        x: { type: 'number' },
        y: { type: 'number' },
      },
    },
    {
      type: 'object',
      required: ['kind', 'trashId'],
      properties: {
        kind: { const: 'trash' },
        trashId: { type: 'string', minLength: 1 },
      },
    },
  ],
};

export const nodeSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://perception-kb.local/schema/node.schema.json',
  title: '主题节点记录 nodes/<id>.json',
  type: 'object',
  required: ['id', 'title', 'storageType', 'placement'],
  additionalProperties: true,
  properties: {
    id: { type: 'string', minLength: 1 },
    title: { type: 'string' },
    aliases: { type: 'array', items: { type: 'string' } },
    storageType: { enum: ['folder', 'text'] },
    kind: { type: 'string' },
    placement: { $ref: '#/$defs/placement' },
    folder: { type: ['string', 'null'] },
    note: { type: 'string' },
    branchColor: { type: 'integer', minimum: 0 },
    links: {
      type: 'array',
      items: {
        type: 'object',
        required: ['type', 'targetNodeId'],
        additionalProperties: true,
        properties: {
          type: { enum: ['requires', 'uses', 'improvesOn', 'appliedIn', 'related'] },
          targetNodeId: { type: 'string', minLength: 1 },
          sourceResourceId: { type: ['string', 'null'] },
          locator: { type: ['string', 'null'] },
          note: { type: ['string', 'null'] },
        },
      },
    },
  },
  $defs: { placement: placementDef },
} as const;

export const catalogSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://perception-kb.local/schema/catalog.schema.json',
  title: '主题资料清单 <主题目录>/catalog.json',
  type: 'object',
  required: ['formatVersion', 'topicId', 'items'],
  additionalProperties: true,
  properties: {
    formatVersion: { type: 'integer', minimum: 1 },
    topicId: { type: 'string', minLength: 1 },
    items: {
      type: 'array',
      items: {
        type: 'object',
        required: ['id', 'kind', 'title', 'path', 'humanSummary', 'aiSummary', 'notes'],
        additionalProperties: true,
        properties: {
          id: { type: 'string', minLength: 1 },
          kind: { enum: ['file', 'project', 'folder', 'reference', 'external'] },
          title: { type: 'string' },
          path: { type: 'string' },
          entryPoint: { type: ['string', 'null'] },
          humanSummary: { type: ['string', 'null'] },
          aiSummary: { type: ['string', 'null'] },
          notes: { type: ['string', 'null'] },
          source: {
            type: ['object', 'null'],
            additionalProperties: true,
            properties: {
              url: { type: ['string', 'null'] },
              locator: { type: ['string', 'null'] },
              authors: { type: ['string', 'null'] },
              year: { type: ['integer', 'null'] },
              version: { type: ['string', 'null'] },
            },
          },
          fingerprint: { type: ['string', 'null'] },
          targetResourceId: { type: ['string', 'null'] },
          originTopicId: { type: ['string', 'null'] },
          project: {
            type: ['object', 'null'],
            additionalProperties: true,
            properties: {
              readme: { type: ['string', 'null'] },
              entry: { type: ['string', 'null'] },
              environment: { type: ['string', 'null'] },
              sample: { type: ['string', 'null'] },
            },
          },
        },
      },
    },
  },
} as const;

export const trashManifestSchema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://perception-kb.local/schema/trash-manifest.schema.json',
  title: '回收清单 trash/<回收编号>/manifest.json',
  type: 'object',
  required: ['id', 'branchRootId', 'previousPlacement', 'removedAt'],
  additionalProperties: true,
  properties: {
    id: { type: 'string', minLength: 1 },
    branchRootId: { type: 'string', minLength: 1 },
    previousPlacement: { $ref: '#/$defs/placement' },
    originalPath: { type: 'array', items: { type: 'string' } },
    removedAt: { type: 'string' },
  },
  $defs: { placement: placementDef },
} as const;

export const SCHEMA_FILES: Record<string, unknown> = {
  'map.schema.json': mapSchema,
  'node.schema.json': nodeSchema,
  'catalog.schema.json': catalogSchema,
  'trash-manifest.schema.json': trashManifestSchema,
};
