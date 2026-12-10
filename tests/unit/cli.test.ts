// 命令行入口的单元测试：参数、格式、批次结构、确定性 ID、令牌、合并计划，
// 以及模块层的只读保证、写入、回执与撤销。真实入口 wmind.cmd 的验收在 tests/cli/acceptance.mjs。
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Library } from '../../electron/core/library';
import { Session } from '../../electron/core/session';
import { parseArgs } from '../../cli/src/args';
import { hashBatch, parseBatch, type ParsedBatch } from '../../cli/src/batch-parse';
import { decodeToken, deterministicId, encodeToken, mergePlans } from '../../cli/src/batch-plan';
import { runBatchApply, runBatchGet, runBatchPreview, runBatchUndo, runBatchValidate } from '../../cli/src/commands-batch';
import { runSearch, runStatus, runTopicGet } from '../../cli/src/commands-read';
import { CliError } from '../../cli/src/errors';
import { parseGuide, validateAiSummary, validateGuide } from '../../cli/src/format';
import { openLibraryAt } from '../../cli/src/library';

function findRoot(start: string): string {
  let dir = start;
  for (;;) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) throw new Error('找不到项目根目录');
    dir = up;
  }
}
const ROOT = findRoot(path.dirname(fileURLToPath(import.meta.url)));
const TMP = path.join(ROOT, 'tests/.tmp/cli-unit');

let counter = 0;
function tmpDir(prefix: string): string {
  counter += 1;
  const dir = path.join(TMP, prefix + '-' + process.pid + '-' + counter);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

after(() => {
  fs.rmSync(TMP, { recursive: true, force: true });
});

const SUMMARY = '【是什么】张正友 2000 年提出的平面标定板相机标定方法论文。【解决什么】只用平面标定板同时估计内参、畸变和外参。【能回答什么】· 为什么标定板必须变换姿态 · 姿态退化时哪些参数不可观 · 闭式解与非线性优化各管什么。【写了什么】单应约束与闭式解、退化情形讨论、最大似然优化与仿真实测。【启示与边界】姿态覆盖决定内参可观性；产线精度需自行验证；不能支持“任意姿态下焦距都稳定”。';

const GUIDE = [
  '# 导读与结论',
  '',
  '## 1. 一句话结论',
  '平面标定在姿态覆盖足够时可以稳定估计内参。',
  '',
  '## 2. 主题地图',
  '- 先读论文笔记，再读代码笔记。',
  '',
  '## 3. 核心结论',
  '- C1 姿态覆盖决定可观性（来源支持，见论文 §3.2）。',
  '',
  '## 4. 判别与边界',
  '- 姿态退化时焦距与主点互相补偿。',
  '',
  '## 5. 开放问题与下一步',
  '- 姿态退化如何自动判定？',
  '- 下一步：补一组实测。',
  '',
  '## 6. 来源清单',
  '- 张正友 2000，DOI 10.1109/34.888718，访问日期 2026-01-01。',
  '',
  '## 7. 生成信息',
  'AI 生成；批次 wmind-unit-b1。',
].join('\n');

/** 整库文件指纹：相对路径、大小与内容哈希（含 .local）。 */
function treeHash(dir: string): string {
  const out: string[] = [];
  const walk = (abs: string, rel: string): void => {
    for (const e of fs.readdirSync(abs, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = path.join(abs, e.name);
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) walk(p, r);
      else if (e.isFile()) {
        const buf = fs.readFileSync(p);
        out.push(r + ' ' + buf.length + ' ' + crypto.createHash('sha1').update(buf).digest('hex'));
      }
    }
  };
  walk(dir, '');
  return out.join('\n');
}

function newLibrary(): string {
  const dir = path.join(tmpDir('kb'), 'kb');
  Library.create(dir);
  return dir;
}

function calibrationId(kb: string): string {
  const lib = Library.open(kb, { repair: false });
  const node = [...lib.nodes.values()].find((n) => n.title.startsWith('Calibration'));
  if (!node) throw new Error('找不到 Calibration');
  return node.id;
}

/** 在 Calibration 下建一个纯文字主题并移入回收站，返回它的 ID。 */
function trashTopic(kb: string): string {
  const s = new Session();
  s.open(kb);
  const lib = s.lib!;
  const calib = [...lib.nodes.values()].find((n) => n.title.startsWith('Calibration'))!;
  const created = s.addNode({ parentId: calib.id, title: '已回收的主题', storageType: 'text', kind: '笔记' }) as { node: { id: string } };
  s.trash(created.node.id);
  const id = created.node.id;
  s.close();
  return id;
}

function writeDraft(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '00-导读与结论.md'), GUIDE);
  fs.writeFileSync(path.join(dir, 'paper.md'), '# 论文笔记\n\n单应约束与闭式解。\n');
}

function makeBatch(kb: string, draft: string, batchId = 'wmind-unit-b1'): Record<string, unknown> {
  const lib = Library.open(kb, { repair: false });
  return {
    schemaVersion: 1,
    batchId,
    libraryId: lib.map.libraryId,
    baseRevision: lib.revision,
    taskId: 'unit',
    operations: [
      { op: 'topic.create', ref: 'answer', parent: { id: calibrationId(kb) }, title: '首题调研结果', storageType: 'folder', kind: '问题' },
      { op: 'resource.addFile', ref: 'guide', topic: { ref: 'answer' }, sourcePath: '00-导读与结论.md', title: '导读与结论' },
      { op: 'resource.addFile', ref: 'note', topic: { ref: 'answer' }, sourcePath: 'paper.md', title: '论文笔记', aiSummary: SUMMARY },
      { op: 'resource.addExternal', ref: 'paper', topic: { ref: 'answer' }, url: 'https://doi.org/10.1109/34.888718', title: 'A Flexible New Technique for Camera Calibration', aiSummary: SUMMARY },
      { op: 'link.add', from: { ref: 'answer' }, to: { id: calibrationId(kb) }, type: 'requires', evidence: { ref: 'note' }, locator: '§3.2' },
    ],
  };
}

function parsedBatch(kb: string, draft: string, batchId?: string): ParsedBatch {
  const batch = makeBatch(kb, draft, batchId) as unknown as ParsedBatch['batch'];
  return { batch, file: path.join(draft, 'batch.json'), dir: draft, batchHash: hashBatch(batch) };
}

// ---------- 参数 ----------

test('参数解析：命令、必填参数与未知参数', () => {
  const a = parseArgs(['status', '--library', 'G:\\kb', '--json']);
  assert.deepEqual(a.path, ['status']);
  assert.equal(a.library, 'G:\\kb');
  assert.equal(a.json, true);

  const s = parseArgs(['search', '--query', '标定', '--include-trash', '--library', 'G:\\kb']);
  assert.equal(s.options.query, '标定');
  assert.equal(s.flags['include-trash'], true);

  assert.throws(() => parseArgs(['status', '--library', 'G:\\kb', '--nope']), /未知参数/);
  assert.throws(() => parseArgs(['status']), /--library/);
  assert.throws(() => parseArgs(['status', '--library', 'kb']), /绝对路径/);
  assert.throws(() => parseArgs(['topic', 'get', '--library', 'G:\\kb']), /--id/);
  assert.throws(() => parseArgs(['batch', 'apply', '--file', 'b.json', '--library', 'G:\\kb']), /--preview-token/);
  assert.throws(() => parseArgs(['status', '--library', 'G:\\kb', '--include-trash']), /不接受参数/);
  assert.throws(() => parseArgs(['batch', 'validate', '--library', 'G:\\kb']), /--file/);

  const h = parseArgs(['help', 'batch', 'apply']);
  assert.equal(h.help, true);
  assert.deepEqual(h.path, ['batch', 'apply']);
});

// ---------- 格式 ----------

test('五段摘要：需求样例无错误也无警告', () => {
  const r = validateAiSummary(SUMMARY);
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.warnings, []);
});

test('五段摘要：缺段、乱序、重复、空段与超长都报错', () => {
  assert.ok(validateAiSummary('【是什么】只有一段。').errors.some((e) => e.code === 'summary-section-missing'));
  const reordered = SUMMARY.replace('【是什么】', '【解决什么】').replace('【解决什么】只用', '【是什么】只用');
  assert.ok(validateAiSummary(reordered).errors.some((e) => e.code === 'summary-section-order' || e.code === 'summary-section-duplicate'));
  const dup = SUMMARY + '【是什么】再来一段。';
  assert.ok(validateAiSummary(dup).errors.some((e) => e.code === 'summary-section-duplicate'));
  const empty = SUMMARY.replace('【写了什么】单应约束与闭式解、退化情形讨论、最大似然优化与仿真实测。', '【写了什么】');
  assert.ok(validateAiSummary(empty).errors.some((e) => e.code === 'summary-section-empty'));
  const long = SUMMARY.replace('【是什么】', '【是什么】' + '长'.repeat(320));
  assert.ok(validateAiSummary(long).errors.some((e) => e.code === 'summary-too-long'));
});

test('五段摘要：超过两句与列点不足只算警告', () => {
  const many = SUMMARY.replace('【是什么】张正友 2000 年提出的平面标定板相机标定方法论文。', '【是什么】第一句。第二句。第三句。');
  const r1 = validateAiSummary(many);
  assert.deepEqual(r1.errors, []);
  assert.ok(r1.warnings.some((w) => w.code === 'summary-too-many-sentences'));

  const onePoint = SUMMARY.replace('· 为什么标定板必须变换姿态 · 姿态退化时哪些参数不可观 · 闭式解与非线性优化各管什么。', '只有一个问题。');
  const r2 = validateAiSummary(onePoint);
  assert.deepEqual(r2.errors, []);
  assert.ok(r2.warnings.some((w) => w.code === 'summary-points'));
});

test('导读与结论：七节齐全可解析，缺节与标题不对报错', () => {
  const doc = parseGuide(GUIDE);
  assert.equal(doc.title, '导读与结论');
  assert.equal(doc.sections.length, 7);
  assert.deepEqual(doc.missing, []);
  assert.deepEqual(doc.duplicate, []);
  assert.ok(doc.sections.find((s) => s.name === '开放问题与下一步')?.text.includes('姿态退化如何自动判定'));

  const ok = validateGuide(GUIDE, '导读与结论');
  assert.deepEqual(ok.errors, []);

  const missing = GUIDE.replace('## 4. 判别与边界\n- 姿态退化时焦距与主点互相补偿。\n', '');
  assert.ok(validateGuide(missing, '导读与结论').errors.some((e) => e.code === 'guide-sections-missing'));
  assert.ok(validateGuide(GUIDE, '随便什么标题').errors.some((e) => e.code === 'guide-title'));

  const long = GUIDE + '\n' + Array.from({ length: 90 }, (_, i) => '行 ' + i).join('\n');
  assert.ok(validateGuide(long, '导读与结论').warnings.some((w) => w.code === 'guide-too-long'));
});

// ---------- 批次结构 ----------

test('结构校验：合格批次没有诊断', () => {
  const r = parseBatch({
    schemaVersion: 1,
    batchId: 'b1',
    libraryId: 'lib-1',
    baseRevision: 'rev',
    taskId: 't1',
    operations: [{ op: 'topic.create', ref: 'a', parent: { id: 'n-1' }, title: 'T', storageType: 'folder', kind: '问题' }],
  });
  assert.deepEqual(r.diagnostics, []);
  assert.equal(r.batch.operations.length, 1);
});

test('结构校验：指针二选一、禁写字段、越界路径、ref 重复与未知操作都定位到操作', () => {
  const r = parseBatch({
    schemaVersion: 1,
    batchId: 'b1',
    libraryId: 'lib-1',
    baseRevision: 'rev',
    taskId: 't1',
    operations: [
      { op: 'topic.create', ref: 'a', parent: { id: 'n-1', ref: 'b' }, title: 'T', storageType: 'folder', kind: '问题' },
      { op: 'topic.create', ref: 'a', parent: { id: 'n-1' }, title: 'T', storageType: 'folder', kind: '问题', humanSummary: 'x' },
      { op: 'resource.addFile', ref: 'c', topic: { ref: 'a' }, sourcePath: '../x.md', title: 'T' },
      { op: 'resource.addFile', ref: 'd', topic: { ref: 'a' }, sourcePath: 'x.md', title: 'T', fingerprint: 'sha1:1' },
      { op: 'topic.delete', ref: 'e', id: 'n-2' },
      { op: 'link.add', from: { id: 'n-1' }, to: { id: 'n-2' }, type: 'unknown' },
      { op: 'resource.addExternal', ref: 'f', topic: { id: 'n-1' }, url: 'ftp://x/y', title: 'T', aiSummary: SUMMARY },
    ],
  });
  const has = (re: RegExp) => r.diagnostics.some((d) => re.test(d.message));
  assert.ok(has(/只能写 id 或 ref/), '指针二选一');
  assert.ok(has(/humanSummary/), '禁写人工摘要');
  assert.ok(has(/向上跳转/), '越界路径');
  assert.ok(has(/fingerprint/), '禁写指纹');
  assert.ok(has(/ref「a」重复/), 'ref 重复');
  assert.ok(has(/op 必须是/), '未知操作');
  assert.ok(has(/type 必须是/), '关系类型');
  assert.ok(has(/http\(s\) 链接/), '外链协议');
  for (const d of r.diagnostics) assert.equal(d.severity, 'error');
  assert.ok(r.diagnostics.every((d) => d.opIndex !== undefined || d.field === 'schemaVersion'));
});

test('结构校验：schemaVersion 与 operations 形状', () => {
  assert.ok(parseBatch({ schemaVersion: 2, batchId: 'b', libraryId: 'l', baseRevision: 'r', taskId: 't', operations: [] }).diagnostics.some((d) => d.field === 'schemaVersion'));
  assert.ok(parseBatch({ schemaVersion: 1, batchId: 'b', libraryId: 'l', baseRevision: 'r', taskId: 't', operations: {} }).diagnostics.some((d) => d.field === 'operations'));
  assert.ok(parseBatch({ schemaVersion: 1, batchId: 'b', libraryId: 'l', baseRevision: 'r', taskId: 't', operations: [], extra: 1 }).diagnostics.some((d) => d.field === 'extra'));
});

// ---------- 确定性 ID、令牌与合并 ----------

test('确定性 ID：同一批次与 ref 稳定，不同 ref 不同', () => {
  const a = deterministicId('n', 'b1', 'topic.create', 'answer');
  assert.equal(a, deterministicId('n', 'b1', 'topic.create', 'answer'));
  assert.notEqual(a, deterministicId('n', 'b1', 'topic.create', 'other'));
  assert.notEqual(a, deterministicId('n', 'b2', 'topic.create', 'answer'));
  assert.match(a, /^n-[0-9a-f]{10}$/);
  assert.match(deterministicId('r', 'b1', 'resource.addFile', 'note'), /^r-[0-9a-f]{10}$/);
});

test('预览令牌：往返一致，坏令牌报 PREVIEW_MISMATCH', () => {
  const payload = { v: 1, root: 'G:\\kb', libraryId: 'lib-1', revision: 'r', scan: 's', batchHash: 'bh', planHash: 'ph', sources: { 'a.md': 'fp' } } as const;
  const token = encodeToken(payload);
  assert.deepEqual(decodeToken(token), payload);
  assert.throws(() => decodeToken('nope'), (err: unknown) => err instanceof CliError && err.code === 'PREVIEW_MISMATCH');
  assert.throws(() => decodeToken(token.slice(0, -4) + 'AAAA'), (err: unknown) => err instanceof CliError && err.code === 'PREVIEW_MISMATCH');
});

test('合并计划：同一路径保留最早 before 与最晚 after，复制与目录去重', () => {
  const plans = [
    { type: 'a', label: 'a', writes: [{ path: 'p', before: 'B', after: 'A1' }], copies: [{ src: 's', dest: 'd' }], createdDirs: ['dir'], nodes: ['n1'] },
    { type: 'b', label: 'b', writes: [{ path: 'p', before: 'B', after: 'A2' }], copies: [{ src: 's', dest: 'd' }], createdDirs: ['dir'], nodes: ['n2'] },
  ] as never;
  const merged = mergePlans(plans, { batchId: 'b1', operations: [1, 2] } as never);
  assert.equal(merged.writes.length, 1);
  assert.equal(merged.writes[0].before, 'B');
  assert.equal(merged.writes[0].after, 'A2');
  assert.equal(merged.copies.length, 1);
  assert.equal(merged.createdDirs.length, 1);
  assert.deepEqual(merged.nodes, ['n1', 'n2']);
  assert.equal(merged.type, 'cliBatch');
});

// ---------- 只读保证 ----------

test('只读命令不写库：待登记文件、待修补元数据与待恢复事务都能诊断', () => {
  const kb = newLibrary();
  const calib = calibrationId(kb);
  const lib = Library.open(kb, { repair: false });
  const folder = lib.nodes.get(calib)?.folder as string;
  fs.writeFileSync(path.join(kb, folder, '未登记笔记.md'), '# 未登记\n');
  const other = [...lib.nodes.values()].find((n) => n.storageType === 'folder' && n.id !== calib);
  const otherFolder = other?.folder as string;
  fs.renameSync(path.join(kb, otherFolder), path.join(kb, otherFolder + '改名'));
  const journalFile = path.join(kb, '.local', 'journal.json');
  fs.mkdirSync(path.dirname(journalFile), { recursive: true });
  fs.writeFileSync(
    journalFile,
    JSON.stringify({
      version: 1,
      seq: 1,
      undo: [],
      redo: [],
      pending: { id: 'op-test', type: 'cliBatch', label: '测试中断', at: new Date().toISOString(), writes: [], copies: [], created: [], createdDirs: [], nodes: [] },
      pendingDirection: 'forward',
    }),
  );

  const before = treeHash(kb);
  const opened = openLibraryAt(kb);
  const status = runStatus(opened).data as Record<string, any>;
  assert.equal(status.writeReady, false);
  assert.ok(status.pendingRepairs.length >= 1, '应报告待修补');
  assert.equal(status.journal.pending, true);
  assert.ok(status.unregistered.total >= 1, '应报告未登记文件');
  assert.ok(status.problems.some((p: { code: string }) => p.code === 'folder-relocated'));

  runSearch(opened, '标定', false);
  runTopicGet(opened, calib);

  const draft = path.join(path.dirname(kb), 'draft');
  writeDraft(draft);
  const parsed = parsedBatch(kb, draft);
  assert.throws(
    () => runBatchValidate(openLibraryAt(kb), parsed),
    (err: unknown) => err instanceof CliError && (err.code === 'RECOVERY_REQUIRED' || err.code === 'LIBRARY_UNHEALTHY'),
  );
  assert.equal(treeHash(kb), before, '只读命令不得改动任何文件');
});

// ---------- 写入、回执与撤销 ----------

test('端到端：校验、预览、应用、重复应用、回执与撤销', () => {
  const kb = newLibrary();
  const draft = path.join(path.dirname(kb), 'draft');
  writeDraft(draft);
  const parsed = parsedBatch(kb, draft);
  const baseRevision = Library.open(kb, { repair: false }).revision;

  const validated = runBatchValidate(openLibraryAt(kb), parsed).data as Record<string, any>;
  assert.equal(validated.valid, true);
  assert.equal(validated.operationCount, 5);

  const previewed = runBatchPreview(openLibraryAt(kb), parsed).data as Record<string, any>;
  const token = previewed.previewToken as string;
  assert.ok(token.startsWith('wmind-pv1.'));
  const actions = (previewed.changes as { action: string }[]).map((c) => c.action);
  assert.deepEqual(actions, ['create-topic', 'add-file', 'add-file', 'add-external', 'add-link']);
  const addFile = (previewed.changes as { action: string; destPath: string; sourcePath: string }[]).filter((c) => c.action === 'add-file');
  assert.equal(addFile.length, 2);
  assert.ok(addFile[0].destPath.endsWith('/00-导读与结论.md'));

  const applied = runBatchApply(openLibraryAt(kb), parsed, token).data as Record<string, any>;
  assert.equal(applied.status, 'applied');
  assert.ok(applied.operationId);
  const topicId = applied.refs.answer as string;
  const noteId = applied.refs.note as string;
  assert.equal(applied.refs.guide, deterministicId('r', 'wmind-unit-b1', 'resource.addFile', 'guide'));

  const topicDir = path.join(kb, 'topics', fs.readdirSync(path.join(kb, 'topics')).find((d) => d.startsWith(topicId + '__')) as string);
  const catalog = JSON.parse(fs.readFileSync(path.join(topicDir, 'catalog.json'), 'utf8'));
  assert.equal(catalog.items.length, 3);
  for (const it of catalog.items) assert.equal(it.humanSummary, null);
  const note = catalog.items.find((it: { id: string }) => it.id === noteId);
  assert.equal(note.aiSummary, SUMMARY);
  assert.equal(fs.readFileSync(path.join(topicDir, 'paper.md'), 'utf8'), fs.readFileSync(path.join(draft, 'paper.md'), 'utf8'));
  const node = JSON.parse(fs.readFileSync(path.join(kb, 'nodes', topicId + '.json'), 'utf8'));
  assert.equal(node.links.length, 1);
  assert.equal(node.links[0].sourceResourceId, noteId);

  const got = runBatchGet(openLibraryAt(kb), 'wmind-unit-b1').data as Record<string, any>;
  assert.equal(got.status, 'applied');
  assert.equal(got.effectiveStatus, 'applied');

  const again = runBatchApply(openLibraryAt(kb), parsed, token).data as Record<string, any>;
  assert.equal(again.replayed, true);
  assert.equal(again.operationId, applied.operationId);
  const catalog2 = JSON.parse(fs.readFileSync(path.join(topicDir, 'catalog.json'), 'utf8'));
  assert.equal(catalog2.items.length, 3, '重复应用不得重复创建');

  const undone = runBatchUndo(openLibraryAt(kb), 'wmind-unit-b1').data as Record<string, any>;
  assert.equal(undone.status, 'undone');
  assert.equal(undone.currentRevision, baseRevision, '撤销后回到基线 revision');
  assert.equal(fs.existsSync(path.join(kb, 'nodes', topicId + '.json')), false);
  assert.equal(fs.existsSync(topicDir), false);

  assert.throws(
    () => runBatchApply(openLibraryAt(kb), parsed, token),
    (err: unknown) => err instanceof CliError && err.code === 'BATCH_ID_CONFLICT',
  );
});

test('应用：令牌与源文件、库改动、批次内容不一致时报结构化冲突', () => {
  const kb = newLibrary();
  const draft = path.join(path.dirname(kb), 'draft');
  writeDraft(draft);
  const parsed = parsedBatch(kb, draft);
  const token = (runBatchPreview(openLibraryAt(kb), parsed).data as { previewToken: string }).previewToken;

  fs.appendFileSync(path.join(draft, 'paper.md'), '\n预览之后改一个字。\n');
  assert.throws(
    () => runBatchApply(openLibraryAt(kb), parsed, token),
    (err: unknown) => err instanceof CliError && err.code === 'PREVIEW_MISMATCH' && (err.details as { reason: string }).reason === 'source-changed',
  );
  assert.equal(fs.existsSync(path.join(kb, 'nodes')), true);
  assert.equal(fs.readdirSync(path.join(kb, 'nodes')).some((f) => f.includes('首题')), false);

  const token2 = (runBatchPreview(openLibraryAt(kb), parsed).data as { previewToken: string }).previewToken;
  const changedBatch = { ...parsed.batch, taskId: 'unit-2' };
  const changed = { ...parsed, batch: changedBatch, batchHash: hashBatch(changedBatch) };
  assert.throws(
    () => runBatchApply(openLibraryAt(kb), changed, token2),
    (err: unknown) => err instanceof CliError && err.code === 'PREVIEW_MISMATCH' && (err.details as { reason: string }).reason === 'batch-changed',
  );

  // 库在预览之后被改动：基线冲突
  const lib = Library.open(kb, { repair: false });
  const target = [...lib.nodes.values()].find((n) => n.title === 'FF Stereo');
  const nodeFile = path.join(kb, 'nodes', (target as { id: string }).id + '.json');
  const record = JSON.parse(fs.readFileSync(nodeFile, 'utf8'));
  record.note = '预览之后在界面里改的';
  fs.writeFileSync(nodeFile, JSON.stringify(record, null, 2) + '\n');
  assert.throws(
    () => runBatchApply(openLibraryAt(kb), parsed, token2),
    (err: unknown) => err instanceof CliError && err.code === 'BASE_REVISION_CONFLICT',
  );
  assert.equal(JSON.parse(fs.readFileSync(nodeFile, 'utf8')).note, '预览之后在界面里改的', '人工改动必须保留');
});

test('撤销：人工编辑导入文件或目录里有外来文件时拒绝', () => {
  const kb = newLibrary();
  const draft = path.join(path.dirname(kb), 'draft');
  writeDraft(draft);
  const parsed = parsedBatch(kb, draft);
  const token = (runBatchPreview(openLibraryAt(kb), parsed).data as { previewToken: string }).previewToken;
  const applied = runBatchApply(openLibraryAt(kb), parsed, token).data as { refs: Record<string, string> };
  const topicDir = path.join(kb, 'topics', fs.readdirSync(path.join(kb, 'topics')).find((d) => d.startsWith(applied.refs.answer + '__')) as string);

  fs.appendFileSync(path.join(topicDir, 'paper.md'), '\n人工补了一段。\n');
  assert.throws(
    () => runBatchUndo(openLibraryAt(kb), 'wmind-unit-b1'),
    (err: unknown) => err instanceof CliError && err.code === 'UNDO_CONFLICT' && (err.details as { reason: string }).reason === 'file-changed',
  );
  assert.ok(fs.readFileSync(path.join(topicDir, 'paper.md'), 'utf8').includes('人工补了一段'));

  fs.writeFileSync(path.join(topicDir, 'paper.md'), fs.readFileSync(path.join(draft, 'paper.md'), 'utf8'));
  fs.writeFileSync(path.join(topicDir, '外来文件.md'), '人工放进来的');
  assert.throws(
    () => runBatchUndo(openLibraryAt(kb), 'wmind-unit-b1'),
    (err: unknown) => err instanceof CliError && err.code === 'UNDO_CONFLICT' && (err.details as { reason: string }).reason === 'foreign-files',
  );
  assert.ok(fs.existsSync(path.join(topicDir, '外来文件.md')));
});

// ---------- 语义校验 ----------

test('语义校验：错误指针、回收节点、同名覆盖、未声明 ref 与导读缺失都定位到操作', () => {
  const kb = newLibrary();
  const trashed = trashTopic(kb);
  const draft = path.join(path.dirname(kb), 'draft');
  writeDraft(draft);
  const lib = Library.open(kb, { repair: false });
  const calib = calibrationId(kb);
  const calibFolder = lib.nodes.get(calib)?.folder as string;
  fs.writeFileSync(path.join(kb, calibFolder, 'paper.md'), '库里已有的同名文件');

  const batch = {
    schemaVersion: 1,
    batchId: 'wmind-unit-bad',
    libraryId: lib.map.libraryId,
    baseRevision: lib.revision,
    taskId: 'unit',
    operations: [
      { op: 'topic.create', ref: 'a', parent: { id: 'n-does-not-exist' }, title: 'A', storageType: 'text', kind: '概念' },
      { op: 'resource.addFile', ref: 'b', topic: { id: lib.map.rootNodeId }, sourcePath: 'paper.md', title: '论文笔记', aiSummary: SUMMARY },
      { op: 'resource.addFile', ref: 'c', topic: { id: calib }, sourcePath: 'paper.md', title: '同名覆盖', aiSummary: SUMMARY },
      { op: 'topic.create', ref: 'd', parent: { id: calib }, title: '缺导读的主题', storageType: 'folder', kind: '问题' },
      { op: 'topic.create', ref: 'e', parent: { id: trashed }, title: '挂在回收站下', storageType: 'text', kind: '概念' },
      { op: 'resource.addFile', ref: 'f', topic: { ref: 'nope' }, sourcePath: 'paper.md', title: '未声明的 ref', aiSummary: SUMMARY },
    ],
  };
  const typed = batch as unknown as ParsedBatch['batch'];
  const parsed: ParsedBatch = { batch: typed, file: path.join(draft, 'batch.json'), dir: draft, batchHash: hashBatch(typed) };
  const before = treeHash(kb);
  let caught: CliError | null = null;
  try {
    runBatchValidate(openLibraryAt(kb), parsed);
  } catch (err) {
    caught = err as CliError;
  }
  assert.ok(caught instanceof CliError);
  assert.equal(caught.code, 'INVALID_BATCH');
  const diags = caught.details.diagnostics as { opIndex?: number; reason?: string; message: string }[];
  assert.ok(diags.some((d) => d.opIndex === 0 && d.reason === 'unknown-topic'), '错误指针');
  assert.ok(diags.some((d) => d.opIndex === 1 && d.reason === 'not-resource-topic'), '资料指向纯文字主题');
  assert.ok(diags.some((d) => d.opIndex === 2 && d.reason === 'dest-exists'), '同名覆盖');
  assert.ok(diags.some((d) => d.reason === 'guide-missing'), '缺导读');
  assert.ok(diags.some((d) => d.opIndex === 4 && d.reason === 'target-in-trash'), '回收节点');
  assert.ok(diags.some((d) => d.opIndex === 5 && d.reason === 'unknown-ref'), '未声明的 ref');
  assert.equal(treeHash(kb), before, '校验失败不得写入');
});

test('语义校验：库 ID 与基线不符分别报 INVALID_BATCH 与 BASE_REVISION_CONFLICT', () => {
  const kb = newLibrary();
  const draft = path.join(path.dirname(kb), 'draft');
  writeDraft(draft);
  const parsed = parsedBatch(kb, draft);

  const wrongIdBatch = { ...parsed.batch, libraryId: 'lib-其他' };
  const wrongId = { ...parsed, batch: wrongIdBatch, batchHash: hashBatch(wrongIdBatch) };
  assert.throws(
    () => runBatchValidate(openLibraryAt(kb), wrongId),
    (err: unknown) => err instanceof CliError && err.code === 'INVALID_BATCH' && (err.details.diagnostics as { field?: string }[]).some((d) => d.field === 'libraryId'),
  );

  const wrongBaseBatch = { ...parsed.batch, baseRevision: 'deadbeef' };
  const wrongBase = { ...parsed, batch: wrongBaseBatch, batchHash: hashBatch(wrongBaseBatch) };
  assert.throws(
    () => runBatchValidate(openLibraryAt(kb), wrongBase),
    (err: unknown) => err instanceof CliError && err.code === 'BASE_REVISION_CONFLICT',
  );
});

test('语义校验：源文件必须在批次目录内，库内文件不能导入', () => {
  const kb = newLibrary();
  const outside = path.join(path.dirname(kb), 'outside');
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, 'paper.md'), 'x');
  const draft = path.join(outside, 'draft');
  writeDraft(draft);
  const lib = Library.open(kb, { repair: false });
  const calib = calibrationId(kb);

  const mk = (sourcePath: string) => {
    const batch = {
      schemaVersion: 1,
      batchId: 'wmind-unit-src',
      libraryId: lib.map.libraryId,
      baseRevision: lib.revision,
      taskId: 'unit',
      operations: [
        { op: 'topic.create', ref: 'a', parent: { id: calib }, title: 'A', storageType: 'folder', kind: '问题' },
        { op: 'resource.addFile', ref: 'g', topic: { ref: 'a' }, sourcePath: '00-导读与结论.md', title: '导读与结论' },
        { op: 'resource.addFile', ref: 'b', topic: { ref: 'a' }, sourcePath, title: '论文笔记', aiSummary: SUMMARY },
      ],
    };
    const typed = batch as unknown as ParsedBatch['batch'];
    return { batch: typed, file: path.join(draft, 'batch.json'), dir: draft, batchHash: hashBatch(typed) } as ParsedBatch;
  };

  assert.throws(
    () => runBatchValidate(openLibraryAt(kb), mk('../paper.md')),
    (err: unknown) => err instanceof CliError && err.code === 'INVALID_BATCH',
  );

  const inLib = path.join(kb, 'draft-in-lib');
  writeDraft(inLib);
  const batchIn = mk('paper.md');
  const parsedIn = { ...batchIn, dir: inLib, file: path.join(inLib, 'batch.json') };
  assert.throws(
    () => runBatchValidate(openLibraryAt(kb), parsedIn),
    (err: unknown) =>
      err instanceof CliError &&
      (err.details.diagnostics as { reason?: string }[]).some((d) => d.reason === 'inside-library'),
  );
});
