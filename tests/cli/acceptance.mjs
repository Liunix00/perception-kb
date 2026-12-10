// 命令行验收：按《01-WMIND-CLI实施需求》第 5 节八项逐条走真实入口 cli/wmind.cmd，核对实际数据。
// 用法：node tests/cli/acceptance.mjs [S1 S2 ...] [--no-gui]
// 每个场景在 tests/.tmp/cli-acceptance/<编号>/ 下自建库；批次里的 ID 与 revision 一律取自 CLI 返回值。

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const CLI = path.join(ROOT, 'cli', 'wmind.cmd');
const BUNDLE = path.join(ROOT, 'dist', 'cli', 'wmind.cjs');
const TMP = path.join(ROOT, 'tests', '.tmp', 'cli-acceptance');
const POWERSHELL = path.join(
  process.env.SystemRoot ?? 'C:\\Windows',
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe',
);

/** 失败时的进程退出码（与 cli/src/errors.ts 一致）。 */
const EXIT = {
  INVALID_ARGUMENT: 2,
  LIBRARY_NOT_FOUND: 3,
  LIBRARY_UNSUPPORTED: 4,
  LIBRARY_UNHEALTHY: 5,
  RECOVERY_REQUIRED: 6,
  INVALID_BATCH: 7,
  BASE_REVISION_CONFLICT: 8,
  PREVIEW_MISMATCH: 9,
  BATCH_ID_CONFLICT: 10,
  BATCH_NOT_FOUND: 11,
  BUSY: 12,
  UNDO_CONFLICT: 13,
  IO_ERROR: 14,
  INTERNAL_ERROR: 70,
};

class Fail extends Error {}

function ok(cond, what) {
  if (!cond) throw new Fail(what);
}
function eq(actual, expected, what) {
  const a = JSON.stringify(actual);
  const b = JSON.stringify(expected);
  if (a !== b) throw new Fail(what + '：期望 ' + b + '，实际 ' + a);
}
function includes(text, part, what) {
  if (!String(text ?? '').includes(part)) throw new Fail(what + '：应包含「' + part + '」，实际「' + text + '」');
}

// ---------- 真实入口调用 ----------

function quoteCmd(s) {
  return '"' + String(s).replace(/"/g, '""') + '"';
}
function quotePs(s) {
  return "'" + String(s).replace(/'/g, "''") + "'";
}

/**
 * 从指定工作目录调用 wmind.cmd。默认经 cmd.exe（不改动参数编码）；
 * via: 'powershell' 时按交付说明里写的 PowerShell 用法调用。
 */
function runCli(args, opts = {}) {
  const cwd = opts.cwd ?? ROOT;
  const env = { ...process.env, ...(opts.env ?? {}) };
  const maxBuffer = 64 * 1024 * 1024;
  let res;
  if (opts.via === 'powershell') {
    const command = '& ' + [CLI, ...args].map(quotePs).join(' ');
    const script =
      'try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch { }; ' +
      '$OutputEncoding = [Text.Encoding]::UTF8; ' +
      command +
      '; exit $LASTEXITCODE';
    res = spawnSync(POWERSHELL, ['-NoProfile', '-NonInteractive', '-Command', script], { cwd, env, encoding: 'buffer', maxBuffer });
  } else {
    // 显式经 cmd.exe 调用：/s 会剥掉最外层引号，参数里的引号原样保留。
    const command = [CLI, ...args].map(quoteCmd).join(' ');
    res = spawnSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', '"' + command + '"'], {
      cwd,
      env,
      encoding: 'buffer',
      maxBuffer,
      windowsVerbatimArguments: true,
    });
  }
  const stdout = res.stdout ? Buffer.from(res.stdout).toString('utf8').replace(/^\uFEFF/, '') : '';
  const stderr = res.stderr ? Buffer.from(res.stderr).toString('utf8') : '';
  let payload = null;
  let parseError = null;
  try {
    payload = JSON.parse(stdout);
  } catch (err) {
    parseError = err;
  }
  return {
    status: res.status,
    spawnError: res.error ?? null,
    stdout,
    stderr,
    payload,
    parseError,
    ok: payload?.ok === true,
    data: payload?.ok === true ? payload.data : null,
    error: payload?.ok === false ? payload.error : null,
  };
}

/** 调用并要求标准输出恰好是一个 JSON 对象。 */
function cli(args, opts) {
  const r = runCli(args, opts);
  ok(!r.spawnError, '启动 wmind.cmd 失败：' + (r.spawnError?.message ?? ''));
  ok(r.parseError === null, '标准输出应为一个 JSON 对象（' + args.join(' ') + '）：' + r.parseError?.message + '\n' + r.stdout.slice(0, 400));
  ok(r.payload && typeof r.payload === 'object' && !Array.isArray(r.payload), '标准输出应是一个 JSON 对象');
  return r;
}

function cliOk(args, opts) {
  const r = cli(args, opts);
  ok(r.ok === true, '命令应成功（' + args.join(' ') + '）：' + JSON.stringify(r.error ?? r.stdout.slice(0, 300)));
  eq(r.status, 0, '成功时退出码应为 0（' + args.join(' ') + '）');
  return r.data;
}

function cliErr(args, code, opts) {
  const r = cli(args, opts);
  ok(r.ok === false, '命令应失败（' + args.join(' ') + '），实际成功');
  eq(r.error.code, code, '错误码（' + args.join(' ') + '）');
  eq(r.status, EXIT[code], '退出码（' + code + '）');
  ok(typeof r.error.message === 'string' && r.error.message.length > 0, '错误应带可读 message');
  ok(r.error.details && typeof r.error.details === 'object', '错误应带 details');
  return r.error;
}

// ---------- 磁盘快照 ----------

/** 库内全部文件的相对路径、大小、修改时间与内容哈希。 */
function snapshot(dir) {
  const out = [];
  const walk = (abs, rel) => {
    for (const e of fs.readdirSync(abs, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = path.join(abs, e.name);
      const r = rel ? rel + '/' + e.name : e.name;
      if (r === '.local/cli-lock') continue;
      if (e.isDirectory()) walk(p, r);
      else if (e.isFile()) {
        const st = fs.statSync(p);
        const buf = fs.readFileSync(p);
        out.push(r + ' ' + st.size + ' ' + st.mtimeMs + ' ' + crypto.createHash('sha1').update(buf).digest('hex'));
      } else out.push(r + ' (other)');
    }
  };
  walk(dir, '');
  return out.join('\n');
}

/** 结构与资料的指纹（不含 .local），用于比较“库内业务内容”。 */
function treeHash(dir, subs = ['nodes', 'topics', 'trash']) {
  const out = [];
  const walk = (abs, rel) => {
    for (const e of fs.readdirSync(abs, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (e.name.startsWith('.')) continue;
      const p = path.join(abs, e.name);
      const r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) walk(p, r);
      else if (e.isFile()) {
        const buf = fs.readFileSync(p);
        out.push(r + ' ' + buf.length + ' ' + crypto.createHash('sha1').update(buf).digest('hex'));
      }
    }
  };
  for (const sub of subs) {
    const abs = path.join(dir, sub);
    if (fs.existsSync(abs)) walk(abs, sub);
  }
  return out.join('\n');
}

function receiptFile(root, batchId) {
  const name = crypto.createHash('sha256').update(batchId, 'utf8').digest('hex').slice(0, 32) + '.json';
  return path.join(root, '.local', 'batches', name);
}

function readJournal(root) {
  const file = path.join(root, '.local', 'journal.json');
  if (!fs.existsSync(file)) return { undo: [], redo: [], pending: null };
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function fresh(id) {
  const dir = path.join(TMP, id);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

// ---------- 草稿与批次 ----------

const SUMMARY_PAPER =
  '【是什么】张正友 2000 年提出的平面标定板相机标定方法论文。【解决什么】只用平面标定板同时估计内参、畸变和外参。' +
  '【能回答什么】· 为什么标定板必须变换姿态 · 姿态退化时哪些参数不可观 · 闭式解与非线性优化各管什么。' +
  '【写了什么】单应约束与闭式解、退化情形讨论、最大似然优化与仿真实测。' +
  '【启示与边界】姿态覆盖决定内参可观性；产线精度需自行验证；不能支持“任意姿态下焦距都稳定”。';

const SUMMARY_COVERAGE =
  '【是什么】一份工程笔记，说明平面标定采集时标定板姿态覆盖的基本要求。【解决什么】解释为什么姿态太少会导致内参估计不稳定。' +
  '【能回答什么】· 至少需要几个姿态 · 姿态如何分布更稳 · 哪些姿态算退化。' +
  '【写了什么】先给覆盖判据，再列采集清单与常见错误。' +
  '【启示与边界】覆盖足够时内参才可观；具体姿态数需按现场验证；不能替代实测重投影误差。';

const SUMMARY_REPROJ =
  '【是什么】一份关于重投影误差的工程笔记。【解决什么】说明如何用重投影误差判断标定结果是否可用。' +
  '【能回答什么】· 误差多大算合格 · 误差偏大时先查什么 · 误差与姿态覆盖的关系。' +
  '【写了什么】给出误差定义、合格线参考与排查顺序。' +
  '【启示与边界】误差合格不等于参数正确；阈值需按项目验证；不能据此判断外参是否准确。';

const COVERAGE_BODY = '# 标定板姿态覆盖说明\n\n采集时让标定板在视场内充分倾斜与平移，覆盖不同姿态。\n';
const REPROJ_BODY = '# 重投影误差笔记\n\n重投影误差是判断标定结果的第一步，但不是全部。\n';

function guideText({ batchId, libraryId, revision }) {
  return [
    '# 导读与结论',
    '',
    '## 一句话结论',
    '平面标定要靠足够的标定板姿态覆盖，内参才可观。',
    '',
    '## 主题地图',
    '- 导读与结论：先读这一份。',
    '- 标定板姿态覆盖说明：讲采集姿态要求，再读它。',
    '- 重投影误差笔记：讲结果怎么判，最后读。',
    '- A Flexible New Technique for Camera Calibration：原始论文，需要时查。',
    '',
    '## 核心结论',
    '- C1 姿态覆盖决定内参可观性。原文定位：论文 §3.2。证据状态：来源支持。',
    '- C2 重投影误差合格不等于参数正确。原文定位：重投影误差笔记。证据状态：待核实。',
    '',
    '## 判别与边界',
    '- 成立条件：标定板姿态充分且不退化。',
    '- 不适用：只有单一姿态的采集。',
    '- 已知反例：姿态退化时焦距不可观。',
    '',
    '## 开放问题与下一步',
    '- 现场需要多少姿态才稳定？下一步：按覆盖清单试拍一组。',
    '- 是否值得继续：值得，先补姿态覆盖数据。',
    '',
    '## 来源清单',
    '- 标定板姿态覆盖说明，WMIND 验收，2026，库内资料 ID 见下。',
    '- 重投影误差笔记，WMIND 验收，2026，库内资料 ID 见下。',
    '- A Flexible New Technique for Camera Calibration，Zhang，2000，https://doi.org/10.1109/34.888718',
    '- 库内资料 ID：{{IDS}}',
    '',
    '## 生成信息',
    'AI 作者：MiniMax 研究会话（wmind 命令行验收）。生成日期：2026-12-10。批次 ID：' +
      batchId +
      '。目标库 ID：' +
      libraryId +
      '。revision：' +
      revision +
      '。',
    '',
  ].join('\n');
}

function writeDrafts(work, { batchId, libraryId, revision }) {
  const dir = path.join(work, 'drafts');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '00-导读与结论.md'), guideText({ batchId, libraryId, revision }), 'utf8');
  fs.writeFileSync(path.join(dir, '标定板姿态覆盖说明.md'), COVERAGE_BODY, 'utf8');
  fs.writeFileSync(path.join(dir, '重投影误差笔记.md'), REPROJ_BODY, 'utf8');
  return dir;
}

function writeBatchFile(work, batch) {
  const abs = path.join(work, 'batch.json');
  fs.writeFileSync(abs, JSON.stringify(batch, null, 2) + '\n', 'utf8');
  return abs;
}

/** 把预览返回的真实资料 ID 写进导读草稿的来源清单（预览是只读的，可以先拿到 ID）。 */
function patchGuideIds(guidePath, refs) {
  const ids = Object.entries(refs)
    .filter(([ref]) => ref !== 'guide' && ref !== 'answer-topic')
    .map(([, id]) => id);
  const text = fs.readFileSync(guidePath, 'utf8');
  ok(text.includes('{{IDS}}'), '导读草稿应留有 ID 占位');
  fs.writeFileSync(guidePath, text.replace('{{IDS}}', ids.join('、')), 'utf8');
}

function standardBatch({ batchId, libraryId, baseRevision, taskId, parentId, linkTargetId }) {
  return {
    schemaVersion: 1,
    batchId,
    libraryId,
    baseRevision,
    taskId,
    operations: [
      {
        op: 'topic.create',
        ref: 'answer-topic',
        parent: { id: parentId },
        title: '首题调研结果',
        storageType: 'folder',
        kind: '问题',
      },
      {
        op: 'resource.addFile',
        ref: 'guide',
        topic: { ref: 'answer-topic' },
        sourcePath: 'drafts/00-导读与结论.md',
        title: '导读与结论',
      },
      {
        op: 'resource.addFile',
        ref: 'coverage',
        topic: { ref: 'answer-topic' },
        sourcePath: 'drafts/标定板姿态覆盖说明.md',
        title: '标定板姿态覆盖说明',
        aiSummary: SUMMARY_COVERAGE,
        source: { authors: 'WMIND 验收', year: 2026, locator: '全文' },
      },
      {
        op: 'resource.addFile',
        ref: 'reproj',
        topic: { ref: 'answer-topic' },
        sourcePath: 'drafts/重投影误差笔记.md',
        title: '重投影误差笔记',
        aiSummary: SUMMARY_REPROJ,
      },
      {
        op: 'resource.addExternal',
        ref: 'paper',
        topic: { ref: 'answer-topic' },
        url: 'https://doi.org/10.1109/34.888718',
        title: 'A Flexible New Technique for Camera Calibration',
        aiSummary: SUMMARY_PAPER,
        source: { authors: 'Zhang Z.', year: 2000 },
      },
      {
        op: 'link.add',
        from: { ref: 'answer-topic' },
        to: { id: linkTargetId },
        type: 'requires',
        evidence: { ref: 'paper' },
        locator: '论文有关平面标定的章节',
        note: '这里需要理解平面标定约束。',
      },
    ],
  };
}

function statusOf(lib, opts) {
  return cliOk(['status', '--library', lib, '--json'], opts);
}

/** 主题 ID 一律从 search 的返回值里取。 */
function topicIdByTitle(lib, title, opts) {
  const s = cliOk(['search', '--query', title, '--library', lib, '--json'], opts);
  const hit = s.hits.find((h) => h.kind === 'topic' && h.title === title);
  ok(hit, '搜索应找到主题「' + title + '」，实际：' + JSON.stringify(s.hits.map((h) => h.title)));
  return hit.id;
}

function trashedTopicId(lib, opts) {
  const s = cliOk(['search', '--query', '旧标定笔记', '--include-trash', '--library', lib, '--json'], opts);
  const hit = s.hits.find((h) => h.inTrash);
  ok(hit, '应能找到回收站里的主题');
  return hit.id;
}

/** 建一份干净的基础库，写好草稿与批次；返回后续要用的路径与 CLI 读到的 ID。 */
function setupCase(fx, id, { batchId, taskId = id }) {
  const dir = fresh(id);
  const lib = path.join(dir, 'lib');
  const base = fx.buildAcceptanceBase(lib);
  const work = path.join(dir, 'work');
  fs.mkdirSync(work, { recursive: true });
  const st = statusOf(lib);
  const calId = topicIdByTitle(lib, 'Calibration、线性代数与矩阵变换');
  const zhangId = topicIdByTitle(lib, '张正友标定');
  writeDrafts(work, { batchId, libraryId: st.libraryId, revision: st.revision });
  const batch = standardBatch({
    batchId,
    libraryId: st.libraryId,
    baseRevision: st.revision,
    taskId,
    parentId: calId,
    linkTargetId: zhangId,
  });
  const batchFile = writeBatchFile(work, batch);
  return {
    dir,
    lib,
    base,
    work,
    st,
    calId,
    zhangId,
    batch,
    batchFile,
    batchId,
    guidePath: path.join(work, 'drafts', '00-导读与结论.md'),
  };
}

function previewOf(c, opts) {
  return cliOk(['batch', 'preview', '--file', c.batchFile, '--library', c.lib, '--json'], opts);
}

function applyOf(c, token, opts) {
  return cliOk(['batch', 'apply', '--file', c.batchFile, '--preview-token', token, '--library', c.lib, '--json'], opts);
}

// ---------- 夹具打包 ----------

let fixturesPromise = null;
function loadFixtures() {
  if (!fixturesPromise) {
    fixturesPromise = (async () => {
      const outfile = path.join(TMP, 'fixtures.mjs');
      fs.mkdirSync(TMP, { recursive: true });
      await build({
        entryPoints: [path.join(ROOT, 'tests', 'cli', 'fixtures.ts')],
        bundle: true,
        platform: 'node',
        format: 'esm',
        outfile,
        logLevel: 'warning',
      });
      return import(pathToFileURL(outfile).href);
    })();
  }
  return fixturesPromise;
}

// ---------- 八项验收 ----------

const scenarios = [
  {
    id: 'S1',
    title: '从另一个目录调用，中文与空格路径下读取当前格式的库',
    async run({ fx }) {
      const dir = fresh('S1');
      const lib = path.join(dir, '验收 库 副本', '感知知识库');
      const cwd = path.join(dir, '另一个 工作目录');
      fs.mkdirSync(cwd, { recursive: true });
      const base = fx.buildAcceptanceBase(lib);

      // 入口可发现：--version / --help 默认是纯文本，--json 时是 JSON
      const ver = runCli(['--version'], { cwd });
      eq(ver.status, 0, '--version 退出码');
      includes(ver.stdout, 'wmind 0.1.0', '--version 文本');
      const verJson = cliOk(['--version', '--json'], { cwd });
      eq(verJson.cliContractVersion, 1, '契约版本');
      eq(verJson.batchSchemaVersion, 1, '批次结构版本');
      const help = runCli(['--help'], { cwd });
      eq(help.status, 0, '--help 退出码');
      includes(help.stdout, 'batch apply', '--help 应列出命令');
      const helpJson = cliOk(['--help', '--json'], { cwd });
      eq(helpJson.commands.length, 8, '--help --json 应列出 8 个命令');

      // 交付说明里写的 PowerShell 用法，从另一个工作目录调用
      const st = cliOk(['status', '--library', lib, '--json'], { cwd, via: 'powershell' });
      eq(path.resolve(st.libraryRoot).toLowerCase(), fs.realpathSync(lib).toLowerCase(), 'libraryRoot 应为解析后的绝对库根');
      eq(st.libraryId, base.libraryId, 'libraryId');
      eq(st.rootNodeId, base.ids.root, 'rootNodeId');
      ok(typeof st.revision === 'string' && st.revision.length === 40, 'revision 应为 sha1');
      ok(typeof st.formatVersion === 'number' && st.formatVersion >= 1, 'formatVersion');
      eq(st.cliContractVersion, 1, 'cliContractVersion');
      eq(st.readOnly, false, 'readOnly');
      eq(st.writeReady, true, 'writeReady');
      eq(st.writeBlockers, [], '没有写入阻塞');
      ok(Array.isArray(st.problems), 'problems 应为数组');
      eq(st.capabilities.batchOperations, ['topic.create', 'resource.addFile', 'resource.addExternal', 'link.add'], 'capabilities.batchOperations');
      for (const cmd of ['status', 'search', 'topic get', 'batch validate', 'batch preview', 'batch get']) {
        ok(st.capabilities.readCommands.includes(cmd), 'capabilities.readCommands 应包含 ' + cmd);
      }

      const s1 = cliOk(['search', '--query', '标定', '--library', lib, '--json'], { cwd, via: 'powershell' });
      const topics1 = s1.hits.filter((h) => h.kind === 'topic');
      ok(topics1.length >= 5, '「标定」应命中多个主题，实际 ' + topics1.length);
      for (const h of s1.hits) {
        ok(
          typeof h.id === 'string' &&
            typeof h.title === 'string' &&
            typeof h.matchedField === 'string' &&
            typeof h.matched === 'string' &&
            Array.isArray(h.path) &&
            typeof h.inTrash === 'boolean',
          '命中条目应含 ID、标题、命中依据、所属路径与回收状态',
        );
      }
      const dups = topics1.filter((h) => h.title === '标定误差');
      eq(dups.length, 2, '同名主题应列出两个候选');
      ok(dups[0].id !== dups[1].id, '同名候选的 ID 不同');
      ok(JSON.stringify(dups[0].path) !== JSON.stringify(dups[1].path), '同名候选的所属路径不同');
      ok(!s1.hits.some((h) => h.inTrash), '默认不含回收项');

      const s2 = cliOk(['search', '--query', '标定', '--include-trash', '--library', lib, '--json'], { cwd });
      const trashed = s2.hits.filter((h) => h.inTrash);
      eq(trashed.length, 1, '含回收站时应有 1 条回收项');
      eq(trashed[0].title, '旧标定笔记', '回收项标题');

      const s3 = cliOk(['search', '--query', 'Zhang calibration', '--library', lib, '--json'], { cwd });
      const aliasHits = s3.hits.filter((h) => h.matchedField === 'alias');
      eq(aliasHits.length, 1, '按别名应命中一个主题');
      eq(aliasHits[0].matched, 'Zhang calibration', '命中的别名');
      const zhangId = aliasHits[0].id;

      const tg = cliOk(['topic', 'get', '--id', zhangId, '--library', lib, '--json'], { cwd, via: 'powershell' });
      eq(tg.id, zhangId, 'topic get 的 ID');
      eq(tg.title, '张正友标定', '题名');
      ok(tg.aliases.includes('Zhang calibration'), '别名');
      eq(tg.kind, '算法', '主题类型');
      eq(tg.inTrash, false, '不在回收站');
      eq(tg.path.map((p) => p.title), ['感知工程师面试', 'Calibration、线性代数与矩阵变换', '单目标定', '张正友标定'], '主上级链');
      eq(tg.children.length, 0, '没有子主题');
      eq(tg.links.length, 1, '关系数量');
      eq(tg.links[0].type, 'uses', '关系类型');
      eq(tg.items.length, 1, '资料数量');
      ok(typeof tg.items[0].humanSummary === 'string' && tg.items[0].humanSummary.length > 0, '已登记资料有人工摘要');
      eq(tg.items[0].status.exists, true, '资料文件存在');
      eq(tg.brief, null, '该主题没有导读');
      eq(tg.openQuestions.available, false, '没有开放问题');

      const tgTrash = cliOk(['topic', 'get', '--id', trashed[0].id, '--library', lib, '--json'], { cwd });
      eq(tgTrash.inTrash, true, '回收站主题可读出');
      ok(typeof tgTrash.trashId === 'string', '带回收块 ID');

      // 错误路径同样给出可解析的 JSON 与对应退出码
      cliErr(['status', '--library', 'relative\\path', '--json'], 'INVALID_ARGUMENT', { cwd });
      cliErr(['status', '--library', path.join(dir, '不存在的库'), '--json'], 'LIBRARY_NOT_FOUND', { cwd });
      cliErr(['status', '--library', cwd, '--json'], 'LIBRARY_NOT_FOUND', { cwd });
    },
  },

  {
    id: 'S2a',
    title: '只读命令遇到待登记文件：可诊断，且不登记、不改任何文件',
    async run({ fx }) {
      const dir = fresh('S2a');
      const lib = path.join(dir, 'lib');
      const base = fx.buildAcceptanceBase(lib);
      // 模拟用户直接从资源管理器往主题目录里放文件
      fs.writeFileSync(base.fileOf('zhang', '新放进来的笔记.md'), '# 新笔记\n', 'utf8');

      const st0 = statusOf(lib);
      const calId = topicIdByTitle(lib, 'Calibration、线性代数与矩阵变换');
      const work = path.join(dir, 'work');
      fs.mkdirSync(work, { recursive: true });
      const batchFile = writeBatchFile(work, {
        schemaVersion: 1,
        batchId: 'acc-s2a-b1',
        libraryId: st0.libraryId,
        baseRevision: st0.revision,
        taskId: 'acc-s2a',
        operations: [
          { op: 'topic.create', ref: 't1', parent: { id: calId }, title: '只读验证主题', storageType: 'text', kind: '概念' },
        ],
      });

      const before = snapshot(lib);
      const st = statusOf(lib);
      eq(st.counts.unregistered, 1, '未登记文件数量');
      eq(st.unregistered.topics[0].topicId, base.ids.zhang, '未登记文件所属主题');
      eq(st.writeReady, true, '未登记文件不阻塞写入');

      const tg = cliOk(['topic', 'get', '--id', base.ids.zhang, '--library', lib, '--json']);
      eq(tg.unregistered.length, 1, 'topic get 列出未登记条目');
      eq(tg.unregistered[0].path, '新放进来的笔记.md', '未登记条目名');
      eq(tg.items.length, 1, '未登记文件不会被登记进清单');

      const s = cliOk(['search', '--query', '新放进来的笔记', '--library', lib, '--json']);
      eq(s.count, 0, '未登记文件不进入搜索');

      const v = cliOk(['batch', 'validate', '--file', batchFile, '--library', lib, '--json']);
      eq(v.valid, true, '校验通过');
      const p = cliOk(['batch', 'preview', '--file', batchFile, '--library', lib, '--json']);
      ok(typeof p.previewToken === 'string' && p.previewToken.startsWith('wmind-pv1.'), '预览给出令牌');
      cliErr(['batch', 'get', '--id', 'acc-s2a-b1', '--library', lib, '--json'], 'BATCH_NOT_FOUND');

      eq(snapshot(lib), before, '只读阶段不得改变文件、清单与日志');
    },
  },

  {
    id: 'S2b',
    title: '只读命令遇到需要修补的元数据：可诊断，且不写回修补',
    async run({ fx }) {
      const dir = fresh('S2b');
      const lib = path.join(dir, 'lib');
      const base = fx.buildAcceptanceBase(lib);
      // 需要修补的两处：删掉一份清单，并把一个主题目录改名
      fs.rmSync(path.join(base.dirOf('zhang'), 'catalog.json'));
      fs.renameSync(base.dirOf('mono'), base.dirOf('mono') + '-改名的目录');

      const before = snapshot(lib);
      const st = statusOf(lib);
      ok(st.pendingRepairs.length >= 2, '应报告待修补项，实际 ' + st.pendingRepairs.length);
      eq(st.writeReady, false, '待修补时不可写');
      ok(st.writeBlockers.some((b) => b.code === 'pending-repairs'), '阻塞原因应为 pending-repairs');
      const codes = st.problems.map((p) => p.code);
      ok(codes.includes('catalog-missing'), '应诊断缺少清单，实际：' + codes.join(','));
      ok(codes.includes('folder-relocated'), '应诊断目录重新定位，实际：' + codes.join(','));

      const tg = cliOk(['topic', 'get', '--id', base.ids.zhang, '--library', lib, '--json']);
      eq(tg.items.length, 0, '缺失的清单只在内存里补成空清单');
      eq(tg.unregistered.length, 1, '目录里的文件此时算未登记');

      const s = cliOk(['search', '--query', '张正友标定', '--library', lib, '--json']);
      ok(s.hits.some((h) => h.kind === 'topic' && h.id === base.ids.zhang), '主题仍可搜索');

      const e = cliErr(
        ['batch', 'validate', '--file', path.join(dir, '没有批次.json'), '--library', lib, '--json'],
        'INVALID_BATCH',
      );
      ok(e.details.diagnostics.some((d) => d.reason === 'unreadable'), '读不到批次文件应给出可操作诊断');

      // 一份本身合格的批次，在待修补的库上被明确拒绝，并指出阻塞原因
      const calId = topicIdByTitle(lib, 'Calibration、线性代数与矩阵变换');
      const work = path.join(dir, 'work');
      fs.mkdirSync(work, { recursive: true });
      const batchFile = writeBatchFile(work, {
        schemaVersion: 1,
        batchId: 'acc-s2b-b1',
        libraryId: st.libraryId,
        baseRevision: st.revision,
        taskId: 'acc-s2b',
        operations: [
          { op: 'topic.create', ref: 't1', parent: { id: calId }, title: '只读验证主题', storageType: 'text', kind: '概念' },
        ],
      });
      const ev = cliErr(['batch', 'validate', '--file', batchFile, '--library', lib, '--json'], 'LIBRARY_UNHEALTHY');
      ok(ev.details.diagnostics.some((d) => d.blocker === 'pending-repairs'), '校验应指出待修补阻塞');
      cliErr(['batch', 'get', '--id', 'acc-s2b-b1', '--library', lib, '--json'], 'BATCH_NOT_FOUND');

      eq(snapshot(lib), before, '只读阶段不得写回修补、不得改变清单与日志');
      ok(!fs.existsSync(path.join(base.dirOf('zhang'), 'catalog.json')), '缺失的清单没有被重建');
    },
  },

  {
    id: 'S2c',
    title: '只读命令遇到历史待恢复事务：可诊断，且不推进恢复',
    async run({ fx }) {
      const c = setupCase(fx, 'S2c', { batchId: 'acc-s2c-b1' });
      const p = previewOf(c);
      // 强制中断：写完第一个文件后断电，库内留下未确认完成的操作
      const err = cliErr(
        ['batch', 'apply', '--file', c.batchFile, '--preview-token', p.previewToken, '--library', c.lib, '--json'],
        'RECOVERY_REQUIRED',
        { env: { WMIND_CLI_FAULT: 'crash-after-writes:1' } },
      );
      eq(err.details.status, 'pending', '中断后回执状态');
      ok(!fs.existsSync(path.join(c.lib, '.local', 'cli-lock')), '写入锁应已释放');

      const before = snapshot(c.lib);
      const st = statusOf(c.lib);
      eq(st.journal.pending, true, '日志里有待完成操作');
      eq(st.writeReady, false, '待恢复时不可写');
      ok(st.writeBlockers.some((b) => b.code === 'pending-transaction'), '阻塞原因应为 pending-transaction');
      includes(st.writeBlockers.find((b) => b.code === 'pending-transaction').message, 'CLI 批次', '阻塞说明应指明是哪一笔操作');

      const g = cliOk(['batch', 'get', '--id', c.batchId, '--library', c.lib, '--json']);
      eq(g.status, 'pending', '回执状态');
      eq(g.effectiveStatus, 'pending', '实际状态');
      eq(g.diagnosis.code, 'interrupted', '诊断');
      eq(g.journal.pending, true, '日志状态');

      const v = cliErr(['batch', 'validate', '--file', c.batchFile, '--library', c.lib, '--json'], 'RECOVERY_REQUIRED');
      ok(v.details.diagnostics.some((d) => d.blocker === 'pending-transaction'), '校验应指出待恢复');
      cliOk(['search', '--query', '标定', '--library', c.lib, '--json']);
      cliOk(['topic', 'get', '--id', c.calId, '--library', c.lib, '--json']);

      eq(snapshot(c.lib), before, '只读阶段不得推进恢复、不得改变文件与日志');
    },
  },

  {
    id: 'S3',
    title: '批内建资料主题 + 两个文件 + 一个网页 + 带依据的关联：预览可审阅，应用后数据正确',
    async run({ fx }) {
      const c = setupCase(fx, 'S3', { batchId: 'acc-s3-b1', taskId: 'acc-s3' });
      const beforePreview = snapshot(c.lib);

      const v = cliOk(['batch', 'validate', '--file', c.batchFile, '--library', c.lib, '--json']);
      eq(v.valid, true, '校验通过');
      eq(v.batchId, c.batchId, 'batchId');
      eq(v.operationCount, 6, '操作数');
      eq(v.diagnostics, [], '无错误诊断');

      const p1 = previewOf(c);
      eq(snapshot(c.lib), beforePreview, '校验与预览不写库');
      ok(typeof p1.previewToken === 'string' && p1.previewToken.startsWith('wmind-pv1.'), '预览令牌');
      eq(p1.summary.topicsCreated, 1, '新建主题数');
      eq(p1.summary.filesAdded, 3, '导入文件数（含导读）');
      eq(p1.summary.externalsAdded, 1, '登记外链数');
      eq(p1.summary.linksAdded, 1, '新增关系数');

      const cTopic = p1.changes.find((ch) => ch.action === 'create-topic');
      eq(cTopic.parentId, c.calId, '拟建节点的上级');
      eq(cTopic.parentTitle, 'Calibration、线性代数与矩阵变换', '上级标题');
      ok(typeof cTopic.folder === 'string' && cTopic.folder.startsWith('topics/' + cTopic.nodeId + '__'), '目标目录带 ID 前缀');
      eq(cTopic.createsDirectory, true, '会建真实目录');
      const cGuide = p1.changes.find((ch) => ch.action === 'add-file' && ch.isGuide);
      ok(cGuide, '预览里能读出导读');
      eq(cGuide.title, '导读与结论', '导读标题');
      const cFiles = p1.changes.filter((ch) => ch.action === 'add-file' && !ch.isGuide);
      eq(cFiles.length, 2, '两份资料文件');
      for (const ch of cFiles) {
        ok(ch.destPath.startsWith(cTopic.folder + '/'), '目标路径在新建主题目录内');
        eq(ch.humanSummary, null, '人工摘要为空');
        eq(ch.hasAiSummary, true, '带 AI 摘要');
        ok(fs.existsSync(ch.sourceResolved), '源文件在批次目录内');
      }
      const cExt = p1.changes.find((ch) => ch.action === 'add-external');
      eq(cExt.url, 'https://doi.org/10.1109/34.888718', '外链地址');
      const cLink = p1.changes.find((ch) => ch.action === 'add-link');
      eq(cLink.fromId, cTopic.nodeId, '关系起点');
      eq(cLink.toId, c.zhangId, '关系终点');
      eq(cLink.type, 'requires', '关系类型');
      eq(cLink.evidenceResourceId, cExt.itemId, '关系依据');
      eq(cLink.direction, '首题调研结果 → 张正友标定', '方向');
      ok(p1.warnings.some((w) => w.code === 'guide-needs-update'), '首次预览应提示导读尚未覆盖资料 ID');

      // 预览已经给出真实 ID：把它们写进导读，再重新预览
      patchGuideIds(c.guidePath, p1.refs);
      const p2 = previewOf(c);
      eq(p2.warnings.filter((w) => w.code === 'guide-needs-update').length, 0, '补上真实 ID 后不再提示');
      eq(p2.guideStatus.length, 1, '涉及一个资料主题');
      eq(p2.guideStatus[0].needsUpdate, false, '导读已覆盖全部资料');
      eq(p2.guideStatus[0].source, 'batch', '导读来自本批次');
      eq(p2.planHash, p1.planHash, '写入计划不变');
      ok(p2.previewToken !== p1.previewToken, '源文件改过之后令牌必须变化');

      const rec = applyOf(c, p2.previewToken);
      eq(rec.batchId, c.batchId, '回执 batchId');
      eq(rec.status, 'applied', '回执状态');
      eq(rec.effectiveStatus, 'applied', '实际状态');
      ok(typeof rec.operationId === 'string' && rec.operationId.length > 0, 'operationId');
      ok(rec.revision !== c.st.revision, '写入后 revision 变化');
      eq(Object.keys(rec.refs).sort(), ['answer-topic', 'coverage', 'guide', 'paper', 'reproj'], 'refs 齐全');
      eq(rec.refs['answer-topic'], p2.refs['answer-topic'], 'refs 与预览一致');
      ok(!fs.existsSync(path.join(c.lib, '.local', 'cli-lock')), '写入锁应已释放');

      const topicId = rec.refs['answer-topic'];
      const tg = cliOk(['topic', 'get', '--id', topicId, '--library', c.lib, '--json']);
      eq(tg.title, '首题调研结果', '新建主题');
      eq(tg.items.length, 4, '资料清单：导读 + 两份文件 + 一个外链');
      const guide = tg.items.find((i) => i.path === '00-导读与结论.md');
      ok(guide, '清单里有导读');
      eq(guide.title, '导读与结论', '导读标题');
      eq(guide.humanSummary, null, '导读人工摘要为空');
      eq(guide.aiSummary, null, '导读豁免 AI 摘要');
      const LABELS = ['【是什么】', '【解决什么】', '【能回答什么】', '【写了什么】', '【启示与边界】'];
      for (const it of tg.items.filter((i) => i.path !== '00-导读与结论.md')) {
        ok(typeof it.aiSummary === 'string' && LABELS.every((l) => it.aiSummary.includes(l)), '五段 AI 摘要：' + it.title);
        eq(it.humanSummary, null, '人工摘要为空：' + it.title);
        eq(it.state, '待写人工摘要', '条目状态：' + it.title);
      }
      const ext = tg.items.find((i) => i.kind === 'external');
      eq(ext.path, 'https://doi.org/10.1109/34.888718', '外链条目路径');
      eq(ext.source.authors, 'Zhang Z.', '外链来源作者');
      eq(ext.source.year, 2000, '外链来源年份');
      const cov = tg.items.find((i) => i.title === '标定板姿态覆盖说明');
      eq(cov.path, '标定板姿态覆盖说明.md', '文件条目路径');
      eq(cov.status.exists, true, '文件已复制');
      eq(cov.source.locator, '全文', '来源定位');
      eq(cov.source.authors, 'WMIND 验收', '来源作者');
      eq(cov.source.year, 2026, '来源年份');

      ok(tg.brief && tg.brief.exists === true, 'brief 可读');
      eq(tg.brief.itemId, guide.id, 'brief 指向导读条目');
      eq(tg.brief.needsUpdate, false, '导读已覆盖');
      eq(tg.brief.missingSections, [], '七节齐全');
      eq(tg.brief.sections.length, 7, '七节');
      includes(tg.brief.text, '一句话结论', '导读正文');
      eq(tg.openQuestions.available, true, '开放问题可读');
      ok(tg.openQuestions.entries.length >= 1, '开放问题条目');

      eq(tg.links.length, 1, '关系数量');
      eq(tg.links[0].type, 'requires', '关系类型');
      eq(tg.links[0].label, '先修', '关系标签');
      eq(tg.links[0].targetNodeId, c.zhangId, '关系目标');
      eq(tg.links[0].sourceResourceId, rec.refs.paper, '关系依据资料');
      eq(tg.links[0].locator, '论文有关平面标定的章节', '关系定位');
      eq(tg.links[0].note, '这里需要理解平面标定约束。', '关系备注');

      // 磁盘上的清单与文件
      ok(tg.folder.startsWith('topics/' + topicId + '__'), '主题目录带 ID 前缀');
      const cat = JSON.parse(fs.readFileSync(path.join(c.lib, tg.folder, 'catalog.json'), 'utf8'));
      eq(cat.items.length, 4, '磁盘清单条目数');
      eq(cat.items.every((i) => i.humanSummary === null), true, '磁盘清单里人工摘要为空');
      eq(cat.items.map((i) => i.id).sort(), [guide.id, cov.id, ext.id, tg.items.find((i) => i.title === '重投影误差笔记').id].sort(), '磁盘清单条目 ID');
      for (const file of ['00-导读与结论.md', '标定板姿态覆盖说明.md', '重投影误差笔记.md']) {
        const dest = path.join(c.lib, tg.folder, file);
        ok(fs.existsSync(dest), '已复制进主题目录：' + file);
        const src = path.join(c.work, 'drafts', file);
        ok(fs.existsSync(src), '草稿文件保留：' + file);
        eq(
          crypto.createHash('sha256').update(fs.readFileSync(dest)).digest('hex'),
          crypto.createHash('sha256').update(fs.readFileSync(src)).digest('hex'),
          '复制内容与草稿一致：' + file,
        );
      }

      const sNew = cliOk(['search', '--query', '首题调研结果', '--library', c.lib, '--json']);
      ok(sNew.hits.some((h) => h.kind === 'topic' && h.id === topicId), '搜索能找到新主题');
      const sItem = cliOk(['search', '--query', '重投影误差', '--library', c.lib, '--json']);
      ok(sItem.hits.some((h) => h.kind === 'item' && h.itemId === rec.refs.reproj), '搜索能找到新资料');

      const g = cliOk(['batch', 'get', '--id', c.batchId, '--library', c.lib, '--json']);
      eq(g.effectiveStatus, 'applied', '查询状态');
      eq(g.operationId, rec.operationId, '同一份回执');

      const journal = readJournal(c.lib);
      eq(journal.undo.length, 1, '整批是一笔操作');
      eq(journal.undo[0].type, 'cliBatch', '操作类型');
      eq(journal.undo[0].meta.batchId, c.batchId, '记录带批次 ID');
      eq(journal.undo[0].meta.cli, true, '记录标明来自命令行');
    },
  },

  {
    id: 'S4',
    title: '错误库 ID、错误指针、回收节点、路径越界、同名覆盖与非法字段：逐条定位，失败无部分写入',
    async run({ fx }) {
      const dir = fresh('S4');
      const lib = path.join(dir, 'lib');
      const base = fx.buildAcceptanceBase(lib);
      const work = path.join(dir, 'work');
      const drafts = path.join(work, 'drafts');
      fs.mkdirSync(drafts, { recursive: true });
      const st = statusOf(lib);
      const calId = topicIdByTitle(lib, 'Calibration、线性代数与矩阵变换');
      const zhangId = topicIdByTitle(lib, '张正友标定');
      const trashedId = trashedTopicId(lib);

      fs.writeFileSync(path.join(drafts, '标定板姿态覆盖说明.md'), COVERAGE_BODY, 'utf8');
      fs.writeFileSync(path.join(drafts, '标定论文.pdf'), 'not really a pdf', 'utf8');
      fs.writeFileSync(path.join(drafts, '缺摘要.md'), '# 缺摘要\n', 'utf8');
      fs.writeFileSync(path.join(drafts, '坏摘要.md'), '# 坏摘要\n', 'utf8');

      const before = snapshot(lib);

      // 结构错误：字段不在契约里、路径越界、链接不是 http(s)、指针二选一、ref 重复
      const structFile = writeBatchFile(work, {
        schemaVersion: 2,
        batchId: 'acc-s4-struct',
        libraryId: st.libraryId,
        baseRevision: st.revision,
        taskId: 'acc-s4',
        note: '顶层未知字段',
        operations: [
          {
            op: 'topic.create',
            ref: 't1',
            parent: { id: calId },
            title: '结构错误',
            storageType: 'folder',
            kind: '问题',
            humanSummary: '人工摘要不由命令行写入',
          },
          {
            op: 'resource.addFile',
            ref: 'f1',
            topic: { id: calId },
            sourcePath: '../越界.md',
            title: '越界',
            aiSummary: SUMMARY_COVERAGE,
          },
          {
            op: 'resource.addExternal',
            ref: 'e1',
            topic: { id: calId },
            url: 'ftp://example.com/x',
            title: '非 http 链接',
            aiSummary: SUMMARY_PAPER,
          },
          {
            op: 'link.add',
            from: { id: calId },
            to: { id: zhangId },
            type: 'requires',
            evidence: { id: 'x', ref: 'y' },
          },
          {
            op: 'topic.create',
            ref: 't1',
            parent: { id: calId },
            title: '重复 ref',
            storageType: 'text',
            kind: '概念',
          },
        ],
      });
      const eStruct = cliErr(['batch', 'validate', '--file', structFile, '--library', lib, '--json'], 'INVALID_BATCH');
      const sd = eStruct.details.diagnostics;
      for (const [opIndex, field] of [
        [0, 'operations[0].humanSummary'],
        [1, 'operations[1].sourcePath'],
        [2, 'operations[2].url'],
        [3, 'operations[3].evidence'],
        [4, 'operations[4].ref'],
      ]) {
        ok(
          sd.some((d) => d.opIndex === opIndex && d.field === field),
          '结构错误应定位到操作 ' + opIndex + ' 的 ' + field + '，实际：' + JSON.stringify(sd.map((d) => [d.opIndex, d.field])),
        );
      }
      ok(sd.some((d) => d.field === 'schemaVersion'), '应指出 schemaVersion 不受支持');
      ok(sd.some((d) => d.field === 'note'), '应指出顶层未知字段');
      cliErr(['batch', 'preview', '--file', structFile, '--library', lib, '--json'], 'INVALID_BATCH');
      eq(snapshot(lib), before, '结构校验失败不得写入');

      // 语义错误：错误库 ID、错误指针、回收节点、同名覆盖、缺依据与非法字段
      const semFile = writeBatchFile(work, {
        schemaVersion: 1,
        batchId: 'acc-s4-sem',
        libraryId: 'lib-0000000000',
        baseRevision: st.revision,
        taskId: 'acc-s4',
        operations: [
          { op: 'topic.create', ref: 't1', parent: { id: 'n-不存在' }, title: '错误指针', storageType: 'text', kind: '概念' },
          {
            op: 'resource.addFile',
            ref: 'f1',
            topic: { id: trashedId },
            sourcePath: 'drafts/标定板姿态覆盖说明.md',
            title: '回收节点',
            aiSummary: SUMMARY_COVERAGE,
          },
          {
            op: 'resource.addFile',
            ref: 'f2',
            topic: { id: zhangId },
            sourcePath: 'drafts/标定论文.pdf',
            title: '同名覆盖',
            aiSummary: SUMMARY_COVERAGE,
          },
          { op: 'resource.addFile', ref: 'f3', topic: { id: zhangId }, sourcePath: 'drafts/缺摘要.md', title: '缺摘要' },
          {
            op: 'resource.addFile',
            ref: 'f4',
            topic: { id: zhangId },
            sourcePath: 'drafts/坏摘要.md',
            title: '坏摘要',
            aiSummary: '【是什么】只有一段。',
          },
          { op: 'link.add', from: { id: zhangId }, to: { id: calId }, type: 'related', evidence: { id: zhangId } },
          { op: 'topic.create', ref: 't2', parent: { ref: 't3' }, title: '前向引用', storageType: 'text', kind: '概念' },
          { op: 'topic.create', ref: 't3', parent: { id: calId }, title: '后声明', storageType: 'text', kind: '概念' },
        ],
      });
      const eSem = cliErr(['batch', 'validate', '--file', semFile, '--library', lib, '--json'], 'INVALID_BATCH');
      const md = eSem.details.diagnostics;
      for (const [opIndex, field, reason] of [
        [0, 'operations[0].parent', 'unknown-topic'],
        [1, 'operations[1].topic', 'target-in-trash'],
        [2, 'operations[2].sourcePath', 'dest-exists'],
        [3, 'operations[3].aiSummary', 'summary-required'],
        [4, 'operations[4].aiSummary', 'summary-section-missing'],
        [5, 'operations[5].evidence', 'pointer-type-mismatch'],
        [6, 'operations[6].parent', 'unknown-ref'],
      ]) {
        ok(
          md.some((d) => d.opIndex === opIndex && d.field === field && d.reason === reason),
          '语义错误应定位到操作 ' + opIndex + ' 的 ' + field + '（' + reason + '），实际：' +
            JSON.stringify(md.map((d) => [d.opIndex, d.field, d.reason])),
        );
      }
      ok(md.some((d) => d.field === 'libraryId'), '应指出 libraryId 与库不符');
      const destExists = md.find((d) => d.reason === 'dest-exists');
      ok(typeof destExists.existingItemId === 'string', '同名覆盖应指出已有条目');
      cliErr(['batch', 'preview', '--file', semFile, '--library', lib, '--json'], 'INVALID_BATCH');
      eq(snapshot(lib), before, '语义校验失败不得写入');
      ok(!fs.existsSync(receiptFile(lib, 'acc-s4-sem')), '失败不留回执');

      // 基线过期：单独报 BASE_REVISION_CONFLICT，并要求重读
      const staleFile = writeBatchFile(work, {
        schemaVersion: 1,
        batchId: 'acc-s4-stale',
        libraryId: st.libraryId,
        baseRevision: '0'.repeat(40),
        taskId: 'acc-s4',
        operations: [{ op: 'topic.create', ref: 't1', parent: { id: calId }, title: '过期基线', storageType: 'text', kind: '概念' }],
      });
      const eStale = cliErr(['batch', 'validate', '--file', staleFile, '--library', lib, '--json'], 'BASE_REVISION_CONFLICT');
      ok(eStale.details.diagnostics.some((d) => d.field === 'baseRevision'), '应指出 baseRevision 不符');
      eq(snapshot(lib), before, '基线冲突不得写入');

      // 反例对照：同名主题只是警告，并指出候选
      const warnFile = writeBatchFile(work, {
        schemaVersion: 1,
        batchId: 'acc-s4-warn',
        libraryId: st.libraryId,
        baseRevision: st.revision,
        taskId: 'acc-s4',
        operations: [{ op: 'topic.create', ref: 't1', parent: { id: calId }, title: '标定误差', storageType: 'text', kind: '问题' }],
      });
      const pw = cliOk(['batch', 'preview', '--file', warnFile, '--library', lib, '--json']);
      const conflict = pw.warnings.find((w) => w.code === 'name-conflict');
      ok(conflict, '同名主题应给出警告');
      ok(Array.isArray(conflict.candidates) && conflict.candidates.length >= 1, '警告应指出命中项');
      eq(snapshot(lib), before, '预览不写库');

      ok(base.ids.cal === calId, '夹具与 CLI 读到的主题 ID 一致');
    },
  },

  {
    id: 'S5',
    title: '预览后改导读或在界面里编辑目标：旧令牌被拒，人工改动保留，可按新基线重新预览',
    async run({ fx }) {
      const c = setupCase(fx, 'S5', { batchId: 'acc-s5-b1', taskId: 'acc-s5' });
      const p1 = previewOf(c);

      // A：预览后改了要导入的导读文件
      fs.writeFileSync(
        c.guidePath,
        fs.readFileSync(c.guidePath, 'utf8').replace('内参才可观', '内参才可观（维护者改过）'),
        'utf8',
      );
      const snapA = snapshot(c.lib);
      const eA = cliErr(
        ['batch', 'apply', '--file', c.batchFile, '--preview-token', p1.previewToken, '--library', c.lib, '--json'],
        'PREVIEW_MISMATCH',
      );
      eq(eA.details.reason, 'source-changed', '冲突原因');
      includes(String(eA.details.sourcePath), '00-导读与结论.md', '指出被改动的源文件');
      eq(snapshot(c.lib), snapA, '失败不写库');
      ok(!fs.existsSync(receiptFile(c.lib, c.batchId)), '失败不留回执');

      const p2 = previewOf(c);
      ok(p2.previewToken !== p1.previewToken, '源文件改过之后令牌变化');
      eq(p2.planHash, p1.planHash, '写入计划不变');

      // B：预览后在界面里编辑了目标库（改上级主题的备注）
      const p3 = previewOf(c);
      const nodeFile = path.join(c.lib, 'nodes', c.calId + '.json');
      const node = JSON.parse(fs.readFileSync(nodeFile, 'utf8'));
      node.note = '维护者在界面里加的备注';
      fs.writeFileSync(nodeFile, JSON.stringify(node, null, 2) + '\n', 'utf8');
      const snapB = snapshot(c.lib);
      const eB = cliErr(
        ['batch', 'apply', '--file', c.batchFile, '--preview-token', p3.previewToken, '--library', c.lib, '--json'],
        'BASE_REVISION_CONFLICT',
      );
      ok(
        eB.details.diagnostics.some((d) => d.code === 'BASE_REVISION_CONFLICT' && d.field === 'baseRevision'),
        '应指出基线已变',
      );
      eq(snapshot(c.lib), snapB, '人工改动保留，命令未写库');
      const tgB = cliOk(['topic', 'get', '--id', c.calId, '--library', c.lib, '--json']);
      eq(tgB.note, '维护者在界面里加的备注', '人工改动可读');

      // 按新基线重新预览
      const st2 = statusOf(c.lib);
      ok(st2.revision !== c.st.revision, '库 revision 已变化');
      c.batch.baseRevision = st2.revision;
      fs.writeFileSync(c.batchFile, JSON.stringify(c.batch, null, 2) + '\n', 'utf8');
      const p4 = previewOf(c);
      eq(p4.baseRevision, st2.revision, '新基线');

      // C：预览后有人往上级主题目录里放了尚未登记的文件
      const parentFolder = cliOk(['topic', 'get', '--id', c.calId, '--library', c.lib, '--json']).folder;
      const dropped = path.join(c.lib, parentFolder, '外部放进来的文件.md');
      fs.writeFileSync(dropped, '# 外部放进来的文件\n', 'utf8');
      const snapC = snapshot(c.lib);
      const eC = cliErr(
        ['batch', 'apply', '--file', c.batchFile, '--preview-token', p4.previewToken, '--library', c.lib, '--json'],
        'PREVIEW_MISMATCH',
      );
      eq(eC.details.reason, 'library-files-changed', '冲突原因');
      eq(snapshot(c.lib), snapC, '未登记文件保留，命令未写库');

      // 重新预览后可以应用
      const p5 = previewOf(c);
      const rec = applyOf(c, p5.previewToken);
      eq(rec.status, 'applied', '按新基线应用成功');
      eq(snapshot(c.lib).includes('外部放进来的文件.md'), true, '未登记文件仍在');
      const tgC = cliOk(['topic', 'get', '--id', c.calId, '--library', c.lib, '--json']);
      eq(tgC.note, '维护者在界面里加的备注', '人工改动仍在');
      eq(tgC.unregistered.some((u) => u.path === '外部放进来的文件.md'), true, '未登记文件没有被命令行登记');
      const newTopic = cliOk(['topic', 'get', '--id', rec.refs['answer-topic'], '--library', c.lib, '--json']);
      eq(newTopic.items.length, 4, '批次内容完整');
    },
  },

  {
    id: 'S6',
    title: '重发同一批次、同 ID 改正文、强制中断后查询与恢复：不重复、不冲突、不留半批次',
    async run({ fx }) {
      // 重发与同 ID 冲突
      const a = setupCase(fx, 'S6a', { batchId: 'acc-s6a-b1', taskId: 'acc-s6a' });
      const p = previewOf(a);
      const rec = applyOf(a, p.previewToken);
      const treeAfter = treeHash(a.lib);

      const again = applyOf(a, p.previewToken);
      eq(again.replayed, true, '重发同一批次返回同一份回执');
      eq(again.operationId, rec.operationId, '同一 operationId');
      eq(again.revision, rec.revision, 'revision 不变');
      eq(treeHash(a.lib), treeAfter, '不新增内容');
      eq(readJournal(a.lib).undo.length, 1, '不新增操作记录');

      // 已应用过的批次再预览：基线已变，同时提示这批已经应用过
      const pAgain = cliErr(['batch', 'preview', '--file', a.batchFile, '--library', a.lib, '--json'], 'BASE_REVISION_CONFLICT');
      ok(
        pAgain.details.diagnostics.some((d) => d.code === 'batch-already-applied'),
        '再预览应提示该批次已应用过',
      );

      // 同一 batchId 改正文
      const st2 = statusOf(a.lib);
      const changed = JSON.parse(fs.readFileSync(a.batchFile, 'utf8'));
      changed.baseRevision = st2.revision;
      changed.operations[0].title = '改正文后的标题';
      const changedFile = path.join(a.work, 'batch-changed.json');
      fs.writeFileSync(changedFile, JSON.stringify(changed, null, 2) + '\n', 'utf8');
      const eId = cliErr(['batch', 'validate', '--file', changedFile, '--library', a.lib, '--json'], 'BATCH_ID_CONFLICT');
      ok(eId.details.diagnostics.some((d) => d.code === 'BATCH_ID_CONFLICT' && d.reason === 'content-mismatch'), '应指出内容不同');
      const eApply = cliErr(
        ['batch', 'apply', '--file', changedFile, '--preview-token', p.previewToken, '--library', a.lib, '--json'],
        'BATCH_ID_CONFLICT',
      );
      eq(eApply.details.reason, 'content-mismatch', '应用也应拒绝');
      eq(treeHash(a.lib), treeAfter, '冲突不写库');

      // 强制中断 → 查询 → 桌面端恢复补完
      const b = setupCase(fx, 'S6b', { batchId: 'acc-s6b-b1', taskId: 'acc-s6b' });
      const pb = previewOf(b);
      cliErr(
        ['batch', 'apply', '--file', b.batchFile, '--preview-token', pb.previewToken, '--library', b.lib, '--json'],
        'RECOVERY_REQUIRED',
        { env: { WMIND_CLI_FAULT: 'crash-after-writes:1' } },
      );
      const g1 = cliOk(['batch', 'get', '--id', b.batchId, '--library', b.lib, '--json']);
      eq(g1.status, 'pending', '中断后回执为 pending');
      eq(g1.diagnosis.code, 'interrupted', '查询能判断写入被中断');
      const recovered = fx.recoverLibrary(b.lib);
      includes(String(recovered.note), '已补完上次中断的保存', '桌面端恢复应补完');
      const g2 = cliOk(['batch', 'get', '--id', b.batchId, '--library', b.lib, '--json']);
      eq(g2.effectiveStatus, 'applied', '恢复后实际状态为已应用');
      eq(g2.diagnosis.code, 'recovered-forward', '诊断说明由恢复补完');
      const tgB = cliOk(['topic', 'get', '--id', pb.refs['answer-topic'], '--library', b.lib, '--json']);
      eq(tgB.items.length, 4, '恢复后是完整的一批，没有半批次');
      eq(tgB.links.length, 1, '关系也在');
      const replay = applyOf(b, pb.previewToken);
      eq(replay.replayed, true, '恢复后重发返回同一份回执');

      // 写入失败 → 完整回滚
      const c = setupCase(fx, 'S6c', { batchId: 'acc-s6c-b1', taskId: 'acc-s6c' });
      const treeBefore = treeHash(c.lib);
      const pc = previewOf(c);
      const eFail = cliErr(
        ['batch', 'apply', '--file', c.batchFile, '--preview-token', pc.previewToken, '--library', c.lib, '--json'],
        'IO_ERROR',
        { env: { WMIND_CLI_FAULT: 'fail-after-writes:1' } },
      );
      eq(eFail.details.rolledBack, true, '应说明已完整回滚');
      eq(treeHash(c.lib), treeBefore, '回滚后库内没有这批内容');
      ok(!fs.existsSync(receiptFile(c.lib, c.batchId)), '回滚后不留回执');
      const p2 = previewOf(c);
      const recC = applyOf(c, p2.previewToken);
      eq(recC.status, 'applied', '排查后可以重新应用');

      // 中断后、恢复前人工改了目标 → 恢复回退
      const d = setupCase(fx, 'S6d', { batchId: 'acc-s6d-b1', taskId: 'acc-s6d' });
      const pd = previewOf(d);
      cliErr(
        ['batch', 'apply', '--file', d.batchFile, '--preview-token', pd.previewToken, '--library', d.lib, '--json'],
        'RECOVERY_REQUIRED',
        { env: { WMIND_CLI_FAULT: 'crash-after-writes:1' } },
      );
      const pending = readJournal(d.lib).pending;
      ok(pending && Array.isArray(pending.writes), '日志里应有待完成记录');
      const landed = pending.writes.find((w) => {
        if (w.after === null) return false;
        const abs = path.join(d.lib, w.path);
        return fs.existsSync(abs) && fs.readFileSync(abs, 'utf8') === w.after;
      });
      ok(landed, '应有一处已落盘的写入：' + JSON.stringify(pending.writes.map((w) => w.path)));
      const landedAbs = path.join(d.lib, landed.path);
      const landedValue = JSON.parse(fs.readFileSync(landedAbs, 'utf8'));
      landedValue.acceptanceManualEdit = '恢复前的人工改动';
      fs.writeFileSync(landedAbs, JSON.stringify(landedValue, null, 2) + '\n', 'utf8');
      const rolled = fx.recoverLibrary(d.lib);
      includes(String(rolled.note), '回退', '有人工改动时恢复应回退');
      const g3 = cliOk(['batch', 'get', '--id', d.batchId, '--library', d.lib, '--json']);
      eq(g3.effectiveStatus, 'undone', '查询能判断这批没有成功');
      eq(g3.diagnosis.code, 'recovered-backward', '诊断说明已回退');
      const receipt = JSON.parse(fs.readFileSync(receiptFile(d.lib, d.batchId), 'utf8'));
      for (const copy of receipt.copies ?? []) {
        ok(!fs.existsSync(path.join(d.lib, copy.dest)), '回退后批次导入的文件不在库里：' + copy.dest);
      }
      ok(fs.readFileSync(landedAbs, 'utf8').includes('恢复前的人工改动'), '人工改动保留');
    },
  },

  {
    id: 'S7',
    title: '无后续改动时整批撤销；人工编辑或有后续操作时拒绝撤销',
    async run({ fx }) {
      // 无后续改动：整批退回
      const a = setupCase(fx, 'S7a', { batchId: 'acc-s7a-b1', taskId: 'acc-s7a' });
      const treeBefore = treeHash(a.lib);
      const p = previewOf(a);
      const rec = applyOf(a, p.previewToken);
      const j1 = readJournal(a.lib);
      eq(j1.undo.length, 1, '整批是一笔可撤销的操作');
      eq(j1.undo[0].id, rec.operationId, '撤销记录与回执对应');
      eq(j1.undo[0].meta.batchId, a.batchId, '记录带批次 ID');

      const undone = cliOk(['batch', 'undo', '--id', a.batchId, '--library', a.lib, '--json']);
      eq(undone.status, 'undone', '回执状态');
      eq(undone.effectiveStatus, 'undone', '实际状态');
      eq(treeHash(a.lib), treeBefore, '整批退回，结构与文件回到起点');
      const j2 = readJournal(a.lib);
      eq(j2.undo.length, 0, '撤销栈清空');
      eq(j2.redo.length, 1, '记录进入重做栈（界面里可重做）');
      ok(!fs.existsSync(path.join(a.lib, '.local', 'cli-lock')), '写入锁应已释放');

      const again = cliOk(['batch', 'undo', '--id', a.batchId, '--library', a.lib, '--json']);
      eq(again.replayed, true, '重复撤销返回同一份回执');
      const reapply = cliErr(
        ['batch', 'apply', '--file', a.batchFile, '--preview-token', p.previewToken, '--library', a.lib, '--json'],
        'BATCH_ID_CONFLICT',
      );
      eq(reapply.details.reason, 'already-undone', '已撤销的批次不能靠重试复活');

      // 人工编辑后尝试撤销：拒绝覆盖
      const b = setupCase(fx, 'S7b', { batchId: 'acc-s7b-b1', taskId: 'acc-s7b' });
      const pb = previewOf(b);
      const recB = applyOf(b, pb.previewToken);
      const folder = cliOk(['topic', 'get', '--id', recB.refs['answer-topic'], '--library', b.lib, '--json']).folder;
      const edited = path.join(b.lib, folder, '标定板姿态覆盖说明.md');
      fs.appendFileSync(edited, '\n人工补充的一行。\n', 'utf8');
      const snapB = snapshot(b.lib);
      const eB = cliErr(['batch', 'undo', '--id', b.batchId, '--library', b.lib, '--json'], 'UNDO_CONFLICT');
      eq(eB.details.reason, 'file-changed', '冲突原因');
      eq(snapshot(b.lib), snapB, '人工编辑保留，命令未改动库');
      const gB = cliOk(['batch', 'get', '--id', b.batchId, '--library', b.lib, '--json']);
      eq(gB.effectiveStatus, 'applied', '仍是已应用');

      // 有后续操作时不能越过它们撤销
      const c = setupCase(fx, 'S7c', { batchId: 'acc-s7c-b1', taskId: 'acc-s7c' });
      const treeC = treeHash(c.lib);
      const pc = previewOf(c);
      applyOf(c, pc.previewToken);
      const st2 = statusOf(c.lib);
      const second = writeBatchFile(c.work, {
        schemaVersion: 1,
        batchId: 'acc-s7c-b2',
        libraryId: st2.libraryId,
        baseRevision: st2.revision,
        taskId: 'acc-s7c',
        operations: [{ op: 'topic.create', ref: 't2', parent: { id: c.calId }, title: '第二批主题', storageType: 'text', kind: '概念' }],
      });
      const p2 = cliOk(['batch', 'preview', '--file', second, '--library', c.lib, '--json']);
      cliOk(['batch', 'apply', '--file', second, '--preview-token', p2.previewToken, '--library', c.lib, '--json']);
      const eC = cliErr(['batch', 'undo', '--id', c.batchId, '--library', c.lib, '--json'], 'UNDO_CONFLICT');
      eq(eC.details.reason, 'not-top', '冲突原因');
      cliOk(['batch', 'undo', '--id', 'acc-s7c-b2', '--library', c.lib, '--json']);
      cliOk(['batch', 'undo', '--id', c.batchId, '--library', c.lib, '--json']);
      eq(treeHash(c.lib), treeC, '两批都退回后回到起点');
    },
  },

  {
    id: 'S8',
    title: 'GUI 在另一份副本走常用编辑，并打开 CLI 写过的库（端到端 A19）',
    async run() {
      if (process.argv.includes('--no-gui')) {
        console.log('    已按 --no-gui 跳过；GUI 兼容性由 node tests/e2e/run.mjs A19 验证');
        return;
      }
      const main = path.join(ROOT, 'dist', 'main', 'main.js');
      if (!fs.existsSync(main)) {
        const built = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'build.mjs')], { cwd: ROOT, stdio: 'inherit' });
        ok(built.status === 0, '构建桌面端产物失败');
      }
      const res = spawnSync(process.execPath, [path.join(ROOT, 'tests', 'e2e', 'run.mjs'), 'A19'], {
        cwd: ROOT,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
      });
      ok(res.status === 0, '端到端 A19 应通过：\n' + (res.stdout ?? '') + (res.stderr ?? ''));
      const report = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', '.tmp', 'e2e', 'report.json'), 'utf8'));
      const a19 = report.find((r) => r.id === 'A19');
      ok(a19 && a19.ok, 'A19 应通过');
    },
  },
];

// ---------- 运行 ----------

const only = process.argv.slice(2).filter((a) => !a.startsWith('-'));

async function main() {
  ok(fs.existsSync(CLI), '找不到入口：' + CLI);
  if (!fs.existsSync(BUNDLE)) {
    console.log('未找到 dist/cli/wmind.cjs，先构建命令行产物…');
    const built = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'build-cli.mjs')], { cwd: ROOT, stdio: 'inherit' });
    ok(built.status === 0, '构建 dist/cli/wmind.cjs 失败');
  }
  const fx = await loadFixtures();
  const results = [];
  for (const sc of scenarios) {
    if (only.length && !only.includes(sc.id)) continue;
    const t0 = Date.now();
    let error = null;
    try {
      await sc.run({ fx });
    } catch (err) {
      error = err;
    }
    const ms = Date.now() - t0;
    results.push({ id: sc.id, title: sc.title, ok: !error, ms, error: error ? String(error.message ?? error) : null });
    console.log((error ? '✖ ' : '✔ ') + sc.id + ' ' + sc.title + '（' + (ms / 1000).toFixed(1) + ' 秒）');
    if (error) console.log('    ' + String(error.message ?? error).split('\n').join('\n    '));
  }
  fs.mkdirSync(TMP, { recursive: true });
  fs.writeFileSync(path.join(TMP, 'report.json'), JSON.stringify(results, null, 2));
  const failed = results.filter((r) => !r.ok);
  console.log('\n' + results.length + ' 项验收，' + (results.length - failed.length) + ' 项通过，' + failed.length + ' 项失败');
  console.log('验收产物留在：' + TMP);
  process.exit(failed.length ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
