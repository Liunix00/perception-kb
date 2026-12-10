// 批次文件的读取与结构校验：只认契约里的字段，指针、ref 唯一性与类型都在这里拦下。

import fs from 'node:fs';
import path from 'node:path';
import { LINK_TYPES, type LinkType, type ResourceSource } from '../../electron/core/types';
import { errorFromDiagnostics, type Diagnostic } from './errors';
import { BATCH_SCHEMA_VERSION } from './version';
import { sha256Hex, stableStringify } from './hash';
import type { Batch, BatchOp, Pointer } from './batch-types';

export interface ParsedBatch {
  batch: Batch;
  /** batch.json 的绝对路径与所在目录。 */
  file: string;
  dir: string;
  /** 批次内容指纹：同 ID 不同内容据此判定冲突。 */
  batchHash: string;
}

const TOP_KEYS = ['schemaVersion', 'batchId', 'libraryId', 'baseRevision', 'taskId', 'operations'];
const OP_KEYS: Record<string, string[]> = {
  'topic.create': ['op', 'ref', 'parent', 'title', 'storageType', 'kind', 'aliases'],
  'resource.addFile': ['op', 'ref', 'topic', 'sourcePath', 'title', 'aiSummary', 'source'],
  'resource.addExternal': ['op', 'ref', 'topic', 'url', 'title', 'aiSummary', 'source'],
  'link.add': ['op', 'from', 'to', 'type', 'evidence', 'locator', 'note'],
};
const SOURCE_KEYS = ['url', 'locator', 'authors', 'year', 'version'];
const POINTER_KEYS = ['id', 'ref'];

const HUMAN_FIELDS = new Set(['humanSummary', 'humanVerified', 'verified', 'verifiedBy', 'reviewed', 'reviewedBy']);
const FINGERPRINT_FIELDS = new Set(['fingerprint', 'contentFingerprint', 'hash']);
const REPRO_FIELDS = new Set(['reproduced', 'reproduction', 'reproducedAt', 'verifiedReproduction']);

type Add = (message: string, field: string, extra?: Partial<Diagnostic>) => void;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function unknownFieldMessage(key: string, where: string): string {
  if (HUMAN_FIELDS.has(key)) return `${where} 的字段 ${key} 不由命令行写入：人工摘要与人工核实只能由人在桌面端填写`;
  if (FINGERPRINT_FIELDS.has(key)) return `${where} 的字段 ${key} 不由命令行写入：内容指纹由 WMIND 维护`;
  if (REPRO_FIELDS.has(key)) return `${where} 的字段 ${key} 不由命令行写入：实际复现标记只能由人填写`;
  return `${where} 含有未知字段 ${key}`;
}

function reqString(value: unknown, field: string, max: number, add: Add, extra: Partial<Diagnostic> = {}): string | null {
  if (typeof value !== 'string') {
    add(`字段 ${field} 必须是字符串`, field, extra);
    return null;
  }
  const text = value.trim();
  if (!text) {
    add(`字段 ${field} 不能为空`, field, extra);
    return null;
  }
  if (Array.from(text).length > max) {
    add(`字段 ${field} 超过 ${max} 字`, field, extra);
    return null;
  }
  return text;
}

function optString(value: unknown, field: string, max: number, add: Add, extra: Partial<Diagnostic> = {}): string | null | undefined {
  if (value === undefined || value === null) return undefined;
  return reqString(value, field, max, add, extra);
}

function parsePointer(value: unknown, field: string, add: Add, extra: Partial<Diagnostic>): Pointer | null {
  if (!isPlainObject(value)) {
    add(`字段 ${field} 必须是 {"id":"已有ID"} 或 {"ref":"批内别名"}`, field, extra);
    return null;
  }
  for (const key of Object.keys(value)) {
    if (POINTER_KEYS.includes(key)) continue;
    add(`指针 ${field} 不接受字段 ${key}`, `${field}.${key}`, extra);
    return null;
  }
  const idGiven = value.id !== undefined;
  const refGiven = value.ref !== undefined;
  const idOk = typeof value.id === 'string' && value.id.trim() !== '';
  const refOk = typeof value.ref === 'string' && value.ref.trim() !== '';
  if (idGiven && !idOk) {
    add(`指针 ${field}.id 必须是非空字符串`, `${field}.id`, extra);
    return null;
  }
  if (refGiven && !refOk) {
    add(`指针 ${field}.ref 必须是非空字符串`, `${field}.ref`, extra);
    return null;
  }
  if (idGiven === refGiven) {
    add(`指针 ${field} 必须且只能写 id 或 ref 之一`, field, extra);
    return null;
  }
  return idGiven ? { id: (value.id as string).trim() } : { ref: (value.ref as string).trim() };
}

function parseSource(
  value: unknown,
  field: string,
  add: Add,
  extra: Partial<Diagnostic>,
): { ok: true; source: ResourceSource | null } | { ok: false } {
  if (value === undefined || value === null) return { ok: true, source: null };
  if (!isPlainObject(value)) {
    add(`字段 ${field} 必须是对象`, field, extra);
    return { ok: false };
  }
  let ok = true;
  for (const key of Object.keys(value)) {
    if (SOURCE_KEYS.includes(key)) continue;
    add(`字段 ${field}.${key} 不在允许范围内（只接受 ${SOURCE_KEYS.join('、')}）`, `${field}.${key}`, extra);
    ok = false;
  }
  const out: ResourceSource = {};
  for (const key of ['url', 'locator', 'authors', 'version'] as const) {
    const raw = value[key];
    if (raw === undefined || raw === null) continue;
    if (typeof raw !== 'string') {
      add(`字段 ${field}.${key} 必须是字符串`, `${field}.${key}`, extra);
      ok = false;
      continue;
    }
    const text = raw.trim();
    if (text) out[key] = text;
  }
  if (value.year !== undefined && value.year !== null) {
    if (typeof value.year !== 'number' || !Number.isInteger(value.year)) {
      add(`字段 ${field}.year 必须是整数`, `${field}.year`, extra);
      ok = false;
    } else {
      out.year = value.year;
    }
  }
  return ok ? { ok: true, source: Object.keys(out).length ? out : null } : { ok: false };
}

function parseOp(raw: unknown, index: number, refs: Map<string, number>, add: Add): BatchOp | null {
  const at = { opIndex: index };
  if (!isPlainObject(raw)) {
    add(`operations[${index}] 必须是对象`, `operations[${index}]`, at);
    return null;
  }
  const opName = raw.op;
  if (typeof opName !== 'string' || !OP_KEYS[opName]) {
    add(
      `operations[${index}].op 必须是 ${Object.keys(OP_KEYS).join(' / ')} 之一，当前为 ${JSON.stringify(opName)}`,
      `operations[${index}].op`,
      at,
    );
    return null;
  }
  const at2 = { opIndex: index, op: opName };
  const allowed = OP_KEYS[opName];
  for (const key of Object.keys(raw)) {
    if (allowed.includes(key)) continue;
    add(unknownFieldMessage(key, `operations[${index}]`), `operations[${index}].${key}`, at2);
  }

  const ref = (): string | null => {
    const field = `operations[${index}].ref`;
    if (typeof raw.ref !== 'string' || !raw.ref.trim()) {
      add(`字段 ${field} 必须是非空字符串`, field, at2);
      return null;
    }
    const value = raw.ref.trim();
    if (Array.from(value).length > 100) {
      add(`字段 ${field} 超过 100 字`, field, at2);
      return null;
    }
    const prev = refs.get(value);
    if (prev !== undefined) {
      add(`ref「${value}」重复：已在 operations[${prev}] 声明`, field, { ...at2, ref: value, firstOpIndex: prev });
      return null;
    }
    refs.set(value, index);
    return value;
  };

  switch (opName) {
    case 'topic.create': {
      const r = ref();
      const parent = parsePointer(raw.parent, `operations[${index}].parent`, add, at2);
      const title = reqString(raw.title, `operations[${index}].title`, 200, add, at2);
      const storageType = raw.storageType;
      const storageOk = storageType === 'folder' || storageType === 'text';
      if (!storageOk) {
        add(`operations[${index}].storageType 必须是 folder 或 text`, `operations[${index}].storageType`, at2);
      }
      const kind = reqString(raw.kind, `operations[${index}].kind`, 50, add, at2);
      let aliases: string[] | undefined;
      if (raw.aliases !== undefined) {
        const list = raw.aliases;
        if (!Array.isArray(list) || list.some((a) => typeof a !== 'string' || !a.trim())) {
          add(`operations[${index}].aliases 必须是非空字符串数组`, `operations[${index}].aliases`, at2);
        } else if (list.length > 20) {
          add(`operations[${index}].aliases 最多 20 项`, `operations[${index}].aliases`, at2);
        } else {
          aliases = (list as string[]).map((a) => a.trim());
        }
      }
      if (!r || !parent || !title || !kind || !storageOk || raw.aliases !== undefined && aliases === undefined) return null;
      return { op: 'topic.create', ref: r, parent, title, storageType: storageType as 'folder' | 'text', kind, ...(aliases ? { aliases } : {}) };
    }
    case 'resource.addFile': {
      const r = ref();
      const topic = parsePointer(raw.topic, `operations[${index}].topic`, add, at2);
      const sourcePath = reqString(raw.sourcePath, `operations[${index}].sourcePath`, 400, add, at2);
      if (sourcePath !== null) {
        const escapes =
          path.isAbsolute(sourcePath) ||
          /^[a-zA-Z]:/.test(sourcePath) ||
          sourcePath.startsWith('\\\\') ||
          sourcePath.split(/[\\/]+/).some((s) => s === '..');
        if (escapes) {
          add(`sourcePath 必须是批次文件所在目录内的相对路径，不能是绝对路径或向上跳转：${sourcePath}`, `operations[${index}].sourcePath`, at2);
          return null;
        }
      }
      const title = reqString(raw.title, `operations[${index}].title`, 200, add, at2);
      const aiSummary = optString(raw.aiSummary, `operations[${index}].aiSummary`, 2000, add, at2);
      const src = parseSource(raw.source, `operations[${index}].source`, add, at2);
      if (!r || !topic || !sourcePath || !title || aiSummary === null || !src.ok) return null;
      return {
        op: 'resource.addFile',
        ref: r,
        topic,
        sourcePath,
        title,
        ...(aiSummary !== undefined ? { aiSummary } : {}),
        ...(src.source ? { source: src.source } : {}),
      };
    }
    case 'resource.addExternal': {
      const r = ref();
      const topic = parsePointer(raw.topic, `operations[${index}].topic`, add, at2);
      const url = reqString(raw.url, `operations[${index}].url`, 2000, add, at2);
      if (url !== null) {
        let parsed: URL | null = null;
        try {
          parsed = new URL(url);
        } catch {
          parsed = null;
        }
        if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')) {
          add(`url 必须是 http(s) 链接：${url}`, `operations[${index}].url`, at2);
          return null;
        }
      }
      const title = reqString(raw.title, `operations[${index}].title`, 200, add, at2);
      const aiSummary = reqString(raw.aiSummary, `operations[${index}].aiSummary`, 2000, add, at2);
      const src = parseSource(raw.source, `operations[${index}].source`, add, at2);
      if (!r || !topic || !url || !title || !aiSummary || !src.ok) return null;
      return {
        op: 'resource.addExternal',
        ref: r,
        topic,
        url,
        title,
        aiSummary,
        ...(src.source ? { source: src.source } : {}),
      };
    }
    default: {
      const from = parsePointer(raw.from, `operations[${index}].from`, add, at2);
      const to = parsePointer(raw.to, `operations[${index}].to`, add, at2);
      const type = raw.type;
      const typeOk = typeof type === 'string' && (LINK_TYPES as readonly string[]).includes(type);
      if (!typeOk) {
        add(`operations[${index}].type 必须是 ${LINK_TYPES.join(' / ')} 之一`, `operations[${index}].type`, at2);
      }
      let evidence: Pointer | undefined;
      if (raw.evidence !== undefined && raw.evidence !== null) {
        const parsed = parsePointer(raw.evidence, `operations[${index}].evidence`, add, at2);
        if (!parsed) return null;
        evidence = parsed;
      }
      const locator = optString(raw.locator, `operations[${index}].locator`, 500, add, at2);
      const note = optString(raw.note, `operations[${index}].note`, 500, add, at2);
      if (!from || !to || !typeOk || locator === null || note === null) return null;
      return {
        op: 'link.add',
        from,
        to,
        type: type as LinkType,
        ...(evidence ? { evidence } : {}),
        ...(locator !== undefined ? { locator } : {}),
        ...(note !== undefined ? { note } : {}),
      };
    }
  }
}

function emptyBatch(): Batch {
  return { schemaVersion: BATCH_SCHEMA_VERSION, batchId: '', libraryId: '', baseRevision: '', taskId: '', operations: [] };
}

/** 结构校验：返回批次与全部结构诊断。 */
export function parseBatch(value: unknown): { batch: Batch; diagnostics: Diagnostic[] } {
  const diagnostics: Diagnostic[] = [];
  const add: Add = (message, field, extra = {}) => {
    diagnostics.push({ severity: 'error', code: 'INVALID_BATCH', message, field, ...extra });
  };

  if (!isPlainObject(value)) {
    add('批次文件顶层必须是对象', '');
    return { batch: emptyBatch(), diagnostics };
  }
  for (const key of Object.keys(value)) {
    if (TOP_KEYS.includes(key)) continue;
    add(unknownFieldMessage(key, '批次顶层'), key);
  }

  if (value.schemaVersion !== BATCH_SCHEMA_VERSION) {
    add(
      `schemaVersion 必须是 ${BATCH_SCHEMA_VERSION}，当前为 ${JSON.stringify(value.schemaVersion)}`,
      'schemaVersion',
      { supported: BATCH_SCHEMA_VERSION, actual: value.schemaVersion ?? null },
    );
  }
  const batchId = reqString(value.batchId, 'batchId', 200, add);
  const libraryId = reqString(value.libraryId, 'libraryId', 200, add);
  const baseRevision = reqString(value.baseRevision, 'baseRevision', 200, add);
  const taskId = reqString(value.taskId, 'taskId', 200, add);

  const rawOps = value.operations;
  const operations: BatchOp[] = [];
  if (!Array.isArray(rawOps)) {
    add('operations 必须是数组', 'operations');
  } else if (rawOps.length === 0) {
    add('operations 不能为空', 'operations');
  } else if (rawOps.length > 200) {
    add(`operations 最多 200 项，当前 ${rawOps.length} 项`, 'operations');
  } else {
    const refs = new Map<string, number>();
    rawOps.forEach((raw, index) => {
      const parsed = parseOp(raw, index, refs, add);
      if (parsed) operations.push(parsed);
    });
  }

  return {
    batch: {
      schemaVersion: BATCH_SCHEMA_VERSION,
      batchId: batchId ?? '',
      libraryId: libraryId ?? '',
      baseRevision: baseRevision ?? '',
      taskId: taskId ?? '',
      operations,
    },
    diagnostics,
  };
}

export function hashBatch(batch: Batch): string {
  return sha256Hex(stableStringify(batch));
}

/** 读取并结构校验批次文件；结构不合格时抛 INVALID_BATCH（不带任何业务写入）。 */
export function readBatchFile(file: string): ParsedBatch {
  const abs = path.resolve(file);
  let text: string;
  try {
    text = fs.readFileSync(abs, 'utf8');
  } catch (err) {
    throw errorFromDiagnostics(
      [
        {
          severity: 'error',
          code: 'INVALID_BATCH',
          message: `读不到批次文件：${abs}`,
          field: 'file',
          path: abs,
          reason: 'unreadable',
          detail: (err as Error).message,
          nextStep: '确认 --file 指向的 batch.json 存在且可读',
        },
      ],
      [],
      { file: abs },
    );
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (err) {
    throw errorFromDiagnostics(
      [
        {
          severity: 'error',
          code: 'INVALID_BATCH',
          message: `批次文件不是合法 JSON：${(err as Error).message}`,
          field: 'file',
          path: abs,
          reason: 'json-parse',
          nextStep: '修正 JSON 语法后重试',
        },
      ],
      [],
      { file: abs },
    );
  }
  const { batch, diagnostics } = parseBatch(value);
  if (diagnostics.length) {
    const declared = isPlainObject(value) && typeof value.batchId === 'string' ? value.batchId : null;
    throw errorFromDiagnostics(diagnostics, [], { file: abs, batchId: declared });
  }
  return { batch, file: abs, dir: path.dirname(abs), batchHash: hashBatch(batch) };
}
