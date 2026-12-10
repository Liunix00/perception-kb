// 批次命令：validate、preview、apply、get、undo。
// validate、preview、get 只读；apply 与 undo 在持锁后重新打开库，再核对一遍才落盘。

import { CATALOG_FILE } from '../../electron/core/library';
import { exists, isTempName, listDirSafe, readText, statSafe } from '../../electron/core/fsutil';
import { decodeToken, planBatch, type PlanOutcome } from './batch-plan';
import type { ParsedBatch } from './batch-parse';
import type { CommandResult } from './commands-read';
import { CliError } from './errors';
import { contentHash, sha256Hex } from './hash';
import { samePath, type Opened } from './library';
import {
  deleteReceipt,
  readReceipt,
  resolveReceiptState,
  writeReceipt,
  type Receipt,
} from './receipts';

function receiptData(opened: Opened, receipt: Receipt, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    batchId: receipt.batchId,
    status: receipt.status,
    operationId: receipt.operationId,
    refs: receipt.refs,
    revision: receipt.revision,
    currentRevision: opened.lib.revision,
    baseRevision: receipt.baseRevision,
    libraryId: receipt.libraryId,
    libraryRoot: receipt.libraryRoot,
    taskId: receipt.taskId,
    batchHash: receipt.batchHash,
    planHash: receipt.planHash,
    createdAt: receipt.createdAt,
    appliedAt: receipt.appliedAt,
    undoneAt: receipt.undoneAt,
    ...extra,
  };
}

export function runBatchValidate(opened: Opened, parsed: ParsedBatch): CommandResult {
  const outcome = planBatch(opened, parsed);
  const data = {
    batchId: outcome.batch.batchId,
    taskId: outcome.batch.taskId,
    libraryId: outcome.batch.libraryId,
    baseRevision: outcome.batch.baseRevision,
    revision: opened.lib.revision,
    valid: true,
    operationCount: outcome.batch.operations.length,
    operations: outcome.batch.operations.map((op, index) => ({
      index,
      op: op.op,
      ...('ref' in op ? { ref: op.ref } : {}),
      ...(op.op === 'link.add' ? { from: op.from, to: op.to, type: op.type } : {}),
    })),
    refs: outcome.refs,
    guideStatus: outcome.guideStatus,
    warnings: outcome.warnings,
    diagnostics: [],
  };
  const human = [
    `批次 ${data.batchId}：${data.operationCount} 项操作，校验通过`,
    ...outcome.warnings.map((w) => `  警告：${w.message}`),
  ];
  return { data, human };
}

export function runBatchPreview(opened: Opened, parsed: ParsedBatch): CommandResult {
  const outcome = planBatch(opened, parsed);
  const data = {
    batchId: outcome.batch.batchId,
    previewToken: outcome.token,
    baseRevision: outcome.batch.baseRevision,
    revision: opened.lib.revision,
    planHash: outcome.planHash,
    refs: outcome.refs,
    changes: outcome.changes,
    summary: {
      topicsCreated: outcome.changes.filter((c) => c.action === 'create-topic').length,
      filesAdded: outcome.changes.filter((c) => c.action === 'add-file').length,
      externalsAdded: outcome.changes.filter((c) => c.action === 'add-external').length,
      linksAdded: outcome.changes.filter((c) => c.action === 'add-link').length,
      bytesAdded: outcome.changes.reduce((n, c) => n + (c.action === 'add-file' ? c.bytes : 0), 0),
    },
    guideStatus: outcome.guideStatus,
    warnings: outcome.warnings,
  };
  const human = [
    `批次 ${data.batchId} 预览：新建主题 ${data.summary.topicsCreated}，导入文件 ${data.summary.filesAdded}，登记外链 ${data.summary.externalsAdded}，新增关系 ${data.summary.linksAdded}`,
    ...outcome.changes.map((c) => {
      if (c.action === 'create-topic') return `  [${c.opIndex}] 新建主题「${c.title}」→ ${c.folder ?? '（无目录）'}（上级「${c.parentTitle}」）`;
      if (c.action === 'add-file') return `  [${c.opIndex}] 导入「${c.title}」→ ${c.destPath}`;
      if (c.action === 'add-external') return `  [${c.opIndex}] 登记外链「${c.title}」${c.url}`;
      return `  [${c.opIndex}] 关系 ${c.direction}（${c.label}）`;
    }),
    ...outcome.warnings.map((w) => `  警告：${w.message}`),
  ];
  return { data, human };
}

/** 落盘前再核对一次实际目标：文件、目录与源文件都要和计划一致。 */
function preflight(opened: Opened, outcome: PlanOutcome): void {
  const { lib } = opened;
  for (const w of outcome.plan.writes) {
    if (readText(lib.abs(w.path)) !== w.before) {
      throw new CliError('PREVIEW_MISMATCH', `目标文件在预览之后被修改：${w.path}`, {
        reason: 'target-changed',
        path: w.path,
        nextStep: '重新运行 batch preview 再应用',
      });
    }
  }
  for (const d of outcome.plan.createdDirs) {
    if (exists(lib.abs(d))) {
      throw new CliError('PREVIEW_MISMATCH', `目标目录已存在：${d}`, {
        reason: 'target-exists',
        path: d,
        nextStep: '重新运行 batch preview 再应用',
      });
    }
  }
  for (const c of outcome.plan.copies) {
    if (!exists(c.src)) {
      throw new CliError('PREVIEW_MISMATCH', `源文件已不存在：${c.src}`, {
        reason: 'source-missing',
        sourcePath: c.src,
        nextStep: '补回源文件后重新预览',
      });
    }
    if (exists(lib.abs(c.dest))) {
      throw new CliError('PREVIEW_MISMATCH', `目标文件已存在：${c.dest}`, {
        reason: 'target-exists',
        path: c.dest,
        nextStep: '重新运行 batch preview 再应用',
      });
    }
  }
}

/** 仅供验收测试：WMIND_CLI_FAULT=crash-after-writes:<n> 模拟断电，fail-after-writes:<n> 模拟写入失败。 */
function applyFaultInjection(opened: Opened): void {
  const fault = process.env.WMIND_CLI_FAULT;
  if (!fault) return;
  const m = /^(crash|fail)-after-writes:(\d+)$/.exec(fault.trim());
  if (!m) return;
  opened.session.faultAfterWrites = Number(m[2]);
  opened.session.crashMode = m[1] === 'crash';
}

export function runBatchApply(opened: Opened, parsed: ParsedBatch, token: string): CommandResult {
  const { lib, journal, session } = opened;
  const batchId = parsed.batch.batchId;

  const existing = readReceipt(opened.root, batchId);
  if (existing) {
    if (existing.batchHash !== parsed.batchHash) {
      throw new CliError('BATCH_ID_CONFLICT', `批次 ID「${batchId}」已被另一份内容使用`, {
        batchId,
        reason: 'content-mismatch',
        existing: { batchHash: existing.batchHash, status: existing.status },
        incoming: { batchHash: parsed.batchHash },
        nextStep: '换一个 batchId 重新发布',
      });
    }
    const state = resolveReceiptState(opened, existing);
    if (state.effectiveStatus === 'applied') {
      let receipt = existing;
      if (existing.status !== 'applied') {
        receipt = { ...existing, status: 'applied', appliedAt: existing.appliedAt ?? new Date().toISOString() };
        writeReceipt(opened.root, receipt);
      }
      return {
        data: receiptData(opened, receipt, {
          replayed: true,
          effectiveStatus: 'applied',
          ...(state.diagnosis ? { diagnosis: state.diagnosis } : {}),
        }),
        human: [`批次 ${batchId} 已应用过，返回同一份回执（未重复写入）`],
      };
    }
    if (state.effectiveStatus === 'pending') {
      throw new CliError('RECOVERY_REQUIRED', `批次「${batchId}」上次写入被中断，需要先恢复`, {
        batchId,
        status: 'pending',
        operationId: existing.operationId,
        diagnosis: state.diagnosis,
        nextStep: '在桌面端打开该库完成恢复，再运行 batch get 确认结果。',
      });
    }
    if (existing.status !== 'pending') {
      throw new CliError('BATCH_ID_CONFLICT', `批次「${batchId}」已撤销，不能用同一 ID 重新应用`, {
        batchId,
        reason: 'already-undone',
        status: existing.status,
        effectiveStatus: state.effectiveStatus,
        diagnosis: state.diagnosis,
        nextStep: '生成新的 batchId，重新预览后再应用。',
      });
    }
    // 回执是 pending，但恢复流程已回退：允许重新应用。
  }

  const payload = decodeToken(token);
  if (!samePath(payload.root, opened.root)) {
    throw new CliError('PREVIEW_MISMATCH', '预览令牌属于另一个库目录', {
      reason: 'library-root-mismatch',
      expected: payload.root,
      actual: opened.root,
      nextStep: '对当前库重新运行 batch preview',
    });
  }
  if (payload.libraryId !== lib.map.libraryId) {
    throw new CliError('PREVIEW_MISMATCH', '预览令牌属于另一个库', {
      reason: 'library-id-mismatch',
      expected: payload.libraryId,
      actual: lib.map.libraryId,
      nextStep: '对当前库重新运行 batch preview',
    });
  }
  if (payload.batchHash !== parsed.batchHash) {
    throw new CliError('PREVIEW_MISMATCH', '批次内容与预览时不一致', {
      reason: 'batch-changed',
      expected: payload.batchHash,
      actual: parsed.batchHash,
      nextStep: '批次文件改过之后必须重新预览',
    });
  }

  const outcome = planBatch(opened, parsed);

  if (payload.revision !== lib.revision) {
    throw new CliError('BASE_REVISION_CONFLICT', '库在预览之后被改动', {
      reason: 'library-changed-since-preview',
      previewRevision: payload.revision,
      libraryRevision: lib.revision,
      nextStep: '重新运行 status 与 batch preview，再应用',
    });
  }
  if (payload.scan !== lib.scanSignature) {
    throw new CliError('PREVIEW_MISMATCH', '主题目录里的文件在预览之后有变化', {
      reason: 'library-files-changed',
      nextStep: '重新运行 batch preview 再应用',
    });
  }
  for (const s of outcome.sources) {
    const expected = payload.sources[s.sourcePath];
    if (expected !== s.fingerprint) {
      throw new CliError('PREVIEW_MISMATCH', `源文件在预览之后被改动：${s.sourcePath}`, {
        reason: 'source-changed',
        sourcePath: s.sourcePath,
        expected: expected ?? null,
        actual: s.fingerprint,
        nextStep: '源文件改过之后必须重新预览',
      });
    }
  }
  if (payload.planHash !== outcome.planHash) {
    throw new CliError('PREVIEW_MISMATCH', '按当前库状态算出的写入计划与预览时不一致', {
      reason: 'plan-changed',
      expected: payload.planHash,
      actual: outcome.planHash,
      nextStep: '重新运行 batch preview 再应用',
    });
  }
  preflight(opened, outcome);

  const receipt: Receipt = {
    schemaVersion: 1,
    batchId,
    batchHash: parsed.batchHash,
    taskId: parsed.batch.taskId,
    libraryId: lib.map.libraryId,
    libraryRoot: opened.root,
    status: 'pending',
    operationId: null,
    refs: outcome.refs,
    baseRevision: parsed.batch.baseRevision,
    revision: null,
    planHash: outcome.planHash,
    previewTokenDigest: sha256Hex(token).slice(0, 16),
    createdAt: new Date().toISOString(),
    appliedAt: null,
    undoneAt: null,
    copies: outcome.plan.copies.map((c) => {
      const info = outcome.sources.find((s) => s.resolved === c.src);
      return { src: c.src, dest: c.dest, size: info?.size ?? 0, fingerprint: info?.fingerprint ?? '' };
    }),
    createdDirs: outcome.plan.createdDirs,
  };
  writeReceipt(opened.root, receipt);

  applyFaultInjection(opened);
  try {
    session.commitPlan(outcome.plan);
  } catch (err) {
    const message = (err as Error).message;
    if (journal.data.pending) {
      throw new CliError('RECOVERY_REQUIRED', `批次写入被中断，库内留有未确认完成的操作：${message}`, {
        batchId,
        status: 'pending',
        interrupted: true,
        nextStep: '在桌面端打开该库完成恢复（自动补完或回退），再运行 batch get 确认结果。',
      });
    }
    deleteReceipt(opened.root, batchId);
    throw new CliError('IO_ERROR', `写入失败，已完整回滚：${message}`, {
      batchId,
      rolledBack: true,
      nextStep: '库内没有这批内容；排查原因后重新预览并应用。',
    });
  }

  // 落盘后按磁盘重新核对一遍，让内存模型与回执都取自实际文件。
  try {
    lib.reloadFromDisk();
  } catch {
    /* 复核失败不影响已完成的写入：回执仍按内存里的 revision 记录 */
  }

  const entry = journal.peekUndo();
  const applied: Receipt = {
    ...receipt,
    status: 'applied',
    operationId: entry?.id ?? null,
    revision: lib.revision,
    appliedAt: new Date().toISOString(),
  };
  writeReceipt(opened.root, applied);
  return {
    data: receiptData(opened, applied, { effectiveStatus: 'applied', warnings: outcome.warnings }),
    human: [
      `批次 ${batchId} 已应用：operationId ${applied.operationId}，revision ${applied.revision}`,
      ...Object.entries(applied.refs).map(([ref, id]) => `  ${ref} → ${id}`),
      ...outcome.warnings.map((w) => `  警告：${w.message}`),
    ],
  };
}

export function runBatchGet(opened: Opened, batchId: string): CommandResult {
  const receipt = readReceipt(opened.root, batchId);
  if (!receipt) {
    throw new CliError('BATCH_NOT_FOUND', `没有找到批次「${batchId}」的回执`, {
      batchId,
      nextStep: '确认 batchId；从未应用过的批次没有回执。',
    });
  }
  const state = resolveReceiptState(opened, receipt);
  const data = {
    ...receiptData(opened, receipt),
    effectiveStatus: state.effectiveStatus,
    journal: {
      pending: opened.journal.data.pending !== null,
      pendingDirection: opened.journal.data.pendingDirection,
      entryWhere: state.entryWhere,
      entryInvalid: state.invalid,
      invalidReason: state.invalidReason,
    },
    diagnosis: state.diagnosis,
  };
  const human = [
    `批次 ${batchId}：回执 ${receipt.status}，实际 ${state.effectiveStatus}`,
    ...(state.diagnosis ? [`  ${state.diagnosis.message}；下一步：${state.diagnosis.nextStep}`] : []),
  ];
  return { data, human };
}

export function runBatchUndo(opened: Opened, batchId: string): CommandResult {
  const { lib, journal, session } = opened;
  const receipt = readReceipt(opened.root, batchId);
  if (!receipt) {
    throw new CliError('BATCH_NOT_FOUND', `没有找到批次「${batchId}」的回执`, { batchId });
  }
  const state = resolveReceiptState(opened, receipt);
  if (state.effectiveStatus === 'undone') {
    return {
      data: receiptData(opened, receipt, { replayed: true, effectiveStatus: 'undone' }),
      human: [`批次 ${batchId} 已经撤销过，返回同一份回执`],
    };
  }
  if (state.effectiveStatus === 'pending') {
    throw new CliError('UNDO_CONFLICT', `批次「${batchId}」的写入还没有确认完成，不能撤销`, {
      batchId,
      reason: 'batch-pending',
      diagnosis: state.diagnosis,
      nextStep: '先在桌面端完成恢复，再运行 batch get 确认状态。',
    });
  }
  const entry = state.entry;
  if (!entry) {
    throw new CliError('UNDO_CONFLICT', `找不到批次「${batchId}」的撤销记录`, {
      batchId,
      reason: 'entry-missing',
      nextStep: '以库内实际内容为准，命令行无法撤销这笔批次。',
    });
  }
  if (state.entryWhere !== 'undo') {
    throw new CliError('UNDO_CONFLICT', `批次「${batchId}」的记录不在可撤销栈里`, {
      batchId,
      reason: 'not-in-undo-stack',
      entryWhere: state.entryWhere,
    });
  }
  if (entry.invalid) {
    throw new CliError('UNDO_CONFLICT', `批次「${batchId}」的撤销记录已失效`, {
      batchId,
      reason: 'entry-invalid',
      invalidReason: entry.invalidReason ?? null,
    });
  }
  const top = journal.peekUndo();
  if (!top || top.id !== entry.id) {
    throw new CliError('UNDO_CONFLICT', `批次「${batchId}」之后还有别的操作，不能越过它们撤销`, {
      batchId,
      reason: 'not-top',
      topOperationId: top?.id ?? null,
      topLabel: top?.label ?? null,
      nextStep: '先撤销之后的操作（桌面端 Ctrl+Z），或人工处理。',
    });
  }

  for (const w of entry.writes) {
    if (readText(lib.abs(w.path)) !== w.after) {
      throw new CliError('UNDO_CONFLICT', `文件已被改动，不能撤销：${w.path}`, {
        batchId,
        reason: 'file-changed',
        path: w.path,
        nextStep: '人工改动已保留；请人工核对后再决定如何处理。',
      });
    }
  }
  for (const c of receipt.copies ?? []) {
    const abs = lib.abs(c.dest);
    const st = statSafe(abs);
    if (!st) {
      throw new CliError('UNDO_CONFLICT', `批次导入的文件已不存在，不能撤销：${c.dest}`, {
        batchId,
        reason: 'file-missing',
        path: c.dest,
        nextStep: '人工改动已保留；请人工核对后再决定如何处理。',
      });
    }
    if (c.fingerprint && contentHash(abs, st) !== c.fingerprint) {
      throw new CliError('UNDO_CONFLICT', `批次导入的文件已被改动，不能撤销：${c.dest}`, {
        batchId,
        reason: 'file-changed',
        path: c.dest,
        nextStep: '人工改动已保留；请人工核对后再决定如何处理。',
      });
    }
  }
  const createdFiles = new Set(entry.created);
  const createdDirs = new Set(entry.createdDirs);
  for (const d of entry.createdDirs) {
    for (const e of listDirSafe(lib.abs(d))) {
      if (isTempName(e.name)) continue;
      const rel = d + '/' + e.name;
      if (createdFiles.has(rel) || createdDirs.has(rel) || e.name === CATALOG_FILE) continue;
      throw new CliError('UNDO_CONFLICT', `批次新建的目录里有后来加入的内容，不能撤销：${rel}`, {
        batchId,
        reason: 'foreign-files',
        path: rel,
        nextStep: '人工内容已保留；请先移走或人工处理。',
      });
    }
  }

  session.undoEntry(entry);
  const undone: Receipt = { ...receipt, status: 'undone', undoneAt: new Date().toISOString() };
  writeReceipt(opened.root, undone);
  return {
    data: receiptData(opened, undone, { effectiveStatus: 'undone' }),
    human: [`批次 ${batchId} 已整批撤销，库 revision 回到 ${lib.revision}`],
  };
}
