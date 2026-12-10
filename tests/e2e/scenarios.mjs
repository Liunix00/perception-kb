
// 首版验收场景 A01–A18（设计文档第 10 节）。
// 每个场景自建示例库；断言同时看界面与磁盘（nodes/*.json、topics/*/catalog.json、trash/*/manifest.json）。

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { ROOT } from './lib.mjs';
import {
  T,
  Fail,
  ok,
  eq,
  includes,
  waitFor,
  sleep,
  stubOpenDialogs,
  canvasNodes,
  nodeBox,
  center,
  clickNode,
  openMenu,
  menuClick,
  focusNode,
  levelText,
  crumbs,
  topicTitle,
  topicLevel,
  toastText,
  typeDraft,
  waitCreated,
  search,
  searchGo,
  drag,
  emptySpot,
  insertPoint,
  imeStart,
  imeEnd,
  pdfReady,
  readNodes,
  childrenOf,
  findByTitle,
  treeHash,
} from './harness.mjs';

const DIRECTIONS = [
  'Camera 光电成像',
  'Calibration、线性代数与矩阵变换',
  'FF Stereo',
  'YOLO 目标检测',
  'FoundationPose',
  'ROS 软件通信',
];

const SUMMARY = '用不同姿态的平面标定板估计相机参数，可用于解释采集姿态的选择。';
const NOTES = '面试追问：为什么至少需要三个不同姿态？';

async function fit(page) {
  await page.click('button[title="适应窗口"]');
  await sleep(200);
}

/** 打开回收站侧栏，并让画布适应变窄后的宽度。 */
async function openTrash(page) {
  if (!(await page.$(T('trash-drawer')))) await page.click(T('btn-trash'));
  await page.waitForSelector(T('trash-drawer'));
  await fit(page);
}

async function closeTrash(page) {
  if (await page.$(T('trash-drawer'))) await page.click(T('btn-trash'));
  await page.waitForSelector(T('trash-drawer'), { state: 'detached' });
  await fit(page);
}

function toastHas(page, part) {
  return waitFor(async () => (await toastText(page)).includes(part), '提示应包含「' + part + '」');
}

const itemCard = (id) => '[data-testid="item"][data-item-id="' + id + '"]';
const trashBlock = (nodeId) => '[data-testid="trash-block"][data-node-id="' + nodeId + '"]';

function sample(ctx, name = 'lib') {
  const dir = path.join(ctx.dir, name);
  return { dir, s: ctx.fx.buildSample(dir) };
}

// ---------- 命令行入口：与交付给研究会话的是同一个 wmind.cmd ----------

const CLI_ENTRY = path.join(ROOT, 'cli', 'wmind.cmd');

/** 从指定工作目录调用 wmind.cmd，返回解析后的 JSON。 */
function wmind(args, opts = {}) {
  const quote = (v) => '"' + String(v).replace(/"/g, '""') + '"';
  const command = [CLI_ENTRY, ...args].map(quote).join(' ');
  const res = spawnSync(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', '"' + command + '"'], {
    cwd: opts.cwd ?? ROOT,
    encoding: 'buffer',
    maxBuffer: 64 * 1024 * 1024,
    windowsVerbatimArguments: true,
  });
  const text = (res.stdout ? Buffer.from(res.stdout).toString('utf8') : '').replace(/^\uFEFF/, '');
  let payload = null;
  try {
    payload = JSON.parse(text);
  } catch {
    payload = null;
  }
  if (!payload) throw new Fail('命令行输出不是 JSON（' + args.join(' ') + '）：' + text.slice(0, 300));
  return { status: res.status, ok: payload.ok === true, data: payload.data, error: payload.error };
}

function wmindOk(args, opts) {
  const r = wmind(args, opts);
  if (!r.ok || r.status !== 0) throw new Fail('命令行应成功（' + args.join(' ') + '）：' + JSON.stringify(r.error));
  return r.data;
}

const A19_SUMMARY_NOTE =
  '【是什么】一份工程笔记，说明平面标定采集时标定板姿态覆盖的要求。【解决什么】解释姿态太少为什么会让内参估计不稳定。' +
  '【能回答什么】· 至少需要几个姿态 · 姿态怎么分布更稳。【写了什么】先给覆盖判据，再列采集清单。' +
  '【启示与边界】覆盖足够时内参才可观；具体姿态数需现场验证；不能替代实测误差。';

const A19_SUMMARY_PAPER =
  '【是什么】张正友 2000 年提出的平面标定板相机标定方法论文。【解决什么】只用平面标定板同时估计内参、畸变和外参。' +
  '【能回答什么】· 为什么标定板必须变换姿态 · 姿态退化时哪些参数不可观。【写了什么】单应约束与闭式解、退化讨论与最大似然优化。' +
  '【启示与边界】姿态覆盖决定内参可观性；产线精度需自行验证；不能支持任意姿态下焦距都稳定。';

const A19_GUIDE = [
  '# 导读与结论',
  '',
  '## 一句话结论',
  '平面标定要靠足够的标定板姿态覆盖，内参才可观。',
  '',
  '## 主题地图',
  '- 导读与结论：先读这一份。',
  '- 姿态覆盖说明：讲采集姿态要求。',
  '- A Flexible New Technique for Camera Calibration：原始论文。',
  '',
  '## 核心结论',
  '- C1 姿态覆盖决定内参可观性。原文定位：论文 §3.2。证据状态：来源支持。',
  '',
  '## 判别与边界',
  '- 成立条件：标定板姿态充分且不退化。',
  '- 不适用：只有单一姿态的采集。',
  '',
  '## 开放问题与下一步',
  '- 现场需要多少姿态才稳定？下一步：按覆盖清单试拍一组。',
  '',
  '## 来源清单',
  '- 姿态覆盖说明，WMIND 端到端验收，2026。',
  '- A Flexible New Technique for Camera Calibration，Zhang，2000，https://doi.org/10.1109/34.888718',
  '',
  '## 生成信息',
  'AI 作者：MiniMax 研究会话（端到端验收）。生成日期：2026-12-10。批次 ID：e2e-a19-b1。',
  '',
].join('\n');

function hasGit() {
  try {
    execFileSync('git', ['--version'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

export const scenarios = [
  {
    id: 'A01',
    title: '新建知识库并打开总览',
    async run(ctx) {
      const libDir = path.join(ctx.dir, 'lib');
      fs.mkdirSync(libDir, { recursive: true });
      const { app, page } = await ctx.launch(null);
      await stubOpenDialogs(app, [libDir]);
      await page.click(T('new-library'));
      await page.waitForSelector(T('app'), { timeout: 20000 });

      const ns = await canvasNodes(page);
      const roots = ns.filter((n) => n.depth === 0);
      eq(roots.length, 1, '中心主题数量');
      eq(roots[0].title, '感知工程师面试', '中心主题');
      const dirs = ns.filter((n) => n.depth === 1);
      eq(
        dirs.map((n) => n.title).sort(),
        [...DIRECTIONS].sort(),
        '六个方向',
      );
      for (const n of dirs) {
        const rec = ctx.fx.readNode(libDir, n.id);
        eq(rec.storageType, 'folder', n.title + ' 应为资料主题');
        ok(rec.folder.startsWith('topics/' + n.id + '__'), n.title + ' 的目录名应带 ID 前缀');
        ok(fs.existsSync(path.join(libDir, rec.folder, 'catalog.json')), n.title + ' 应有空清单');
        eq(ctx.fx.readCatalog(libDir, n.id).items, [], n.title + ' 的清单应为空');
      }
      ok(fs.existsSync(path.join(libDir, 'map.json')), '有库入口');
      ok(fs.existsSync(path.join(libDir, 'README.md')), '有库说明');
      ok(fs.existsSync(path.join(libDir, 'schema')), '有格式说明');

      // 单击只更新右栏
      const cal = dirs.find((n) => n.title.startsWith('Calibration'));
      await clickNode(page, cal.id);
      eq(await topicTitle(page), cal.title, '单击后右栏标题');
      const afterClick = await canvasNodes(page);
      eq(
        afterClick.find((n) => n.depth === 0).id,
        roots[0].id,
        '单击后画布中心不变',
      );
      eq((await crumbs(page)).at(-1), '感知工程师面试', '单击后路径不变');

      // 右键设为中心才重排画布
      await focusNode(page, cal.id, cal.title);
      const focused = await canvasNodes(page);
      eq(
        focused.find((n) => n.depth === 0).id,
        cal.id,
        '设为中心后画布中心',
      );
      eq(await levelText(page), '第 1 级', '设为中心后的层级');
    },
  },

  {
    id: 'A02',
    title: '第 3 级聚焦、上一级、回到总览',
    async run(ctx) {
      const { dir, s } = sample(ctx);
      const { page } = await ctx.launch(dir);
      const before = treeHash(dir);

      await searchGo(page, '张正友标定');
      eq(await topicTitle(page), '张正友标定', '搜索后选中');
      await focusNode(page, s.ids.zhang, '张正友标定');
      eq(await levelText(page), '第 3 级', '聚焦时仍显示全库层级');
      eq(await crumbs(page), ['感知工程师面试', 'Calibration、线性代数与矩阵变换', '单目标定', '张正友标定'], '聚焦路径');

      await page.click(T('btn-up'));
      await page.waitForFunction(() => document.querySelector('[data-testid="crumb"].current')?.textContent === '单目标定');
      eq(await levelText(page), '第 2 级', '上一级后的层级');
      eq(await crumbs(page), ['感知工程师面试', 'Calibration、线性代数与矩阵变换', '单目标定'], '上一级到实际父主题');

      await page.click(T('btn-overview'));
      await page.waitForFunction(() => document.querySelector('[data-testid="crumb"].current')?.textContent === '感知工程师面试');
      eq(await levelText(page), '第 0 级', '回到总览后的层级');

      eq(treeHash(dir), before, '导航不改动结构与文件');
      ok(fs.existsSync(s.fileOf('zhang', '标定论文.pdf')), '论文仍在原路径');
    },
  },

  {
    id: 'A03',
    title: 'Tab / Enter / 菜单建子级、同级与两类主题',
    async run(ctx) {
      const { dir, s } = sample(ctx);
      const { page } = await ctx.launch(dir);

      // Tab：子主题
      await clickNode(page, s.ids.mono);
      await page.keyboard.press('Tab');
      await typeDraft(page, '标定板设计');
      const a = await waitCreated(page, dir, '标定板设计');
      eq(a.storageType, 'folder', 'Tab 新建的主题类型');
      eq(a.placement.parentId, s.ids.mono, 'Tab 新建的主题上级');

      // Enter：同级主题
      await page.keyboard.press('Enter');
      await typeDraft(page, '标定误差来源');
      const b = await waitCreated(page, dir, '标定误差来源');
      eq(b.placement.parentId, s.ids.mono, '同级主题的上级');
      ok(b.placement.order > a.placement.order, '同级主题排在选中主题之后');

      // 菜单：纯文字主题
      await openMenu(page, s.ids.mono);
      await menuClick(page, '新增纯文字子主题');
      await typeDraft(page, '标定问题清单');
      const c = await waitCreated(page, dir, '标定问题清单');
      eq(c.storageType, 'text', '纯文字主题类型');
      eq(c.folder, null, '纯文字主题没有目录');
      ok(!fs.readdirSync(path.join(dir, 'topics')).some((n) => n.startsWith(c.id + '__')), '纯文字主题不应有目录');

      // 纯文字主题下建资料主题
      await clickNode(page, c.id);
      await page.keyboard.press('Tab');
      await typeDraft(page, '标定问题资料');
      const d = await waitCreated(page, dir, '标定问题资料');
      eq(d.storageType, 'folder', '下级为资料主题');
      eq(d.placement.parentId, c.id, '下级的上级是纯文字主题');

      for (const n of [a, b, d]) {
        ok(fs.existsSync(path.join(dir, n.folder, 'catalog.json')), n.title + ' 应有清单');
        eq(ctx.fx.readCatalog(dir, n.id).items, [], n.title + ' 的清单应为空');
      }

      // 两类主题在图上可辨认
      const styleOf = (id) =>
        page.$eval('[data-canvas] [data-node-id="' + id + '"] [data-testid="node-box"]', (el) => ({
          dash: el.getAttribute('stroke-dasharray'),
          rx: Number(el.getAttribute('rx')),
          h: Number(el.getAttribute('height')),
        }));
      const st = await styleOf(c.id);
      const sf = await styleOf(d.id);
      eq(st.dash, '6 3', '纯文字主题用虚线轮廓');
      eq(sf.dash, null, '资料主题用实线轮廓');
      ok(st.rx === st.h / 2, '纯文字主题为胶囊形');
      ok(sf.rx !== sf.h / 2, '资料主题为圆角矩形');
      const storage = await page.$$eval('[data-canvas] [data-node-id]', (els) => els.map((e) => [e.dataset.nodeId, e.dataset.storage]));
      eq(
        storage.find((x) => x[0] === c.id)[1],
        'text',
        '纯文字主题的标识',
      );
      eq(
        storage.find((x) => x[0] === d.id)[1],
        'folder',
        '资料主题的标识',
      );
    },
  },

  {
    id: 'A04',
    title: '输入法选词不误建节点，取消新建不留痕迹',
    async run(ctx) {
      const { dir, s } = sample(ctx);
      const { page } = await ctx.launch(dir);
      const count = () => readNodes(dir).length;
      const dirs = () => fs.readdirSync(path.join(dir, 'topics')).length;
      const n0 = count();
      const d0 = dirs();

      await clickNode(page, s.ids.diag);
      await page.keyboard.press('Tab');
      await page.waitForSelector(T('node-editor'));

      // 组字
      const ime = await imeStart(page, 'zhang');
      // 组字过程中回车确认候选词：不建节点
      await page.evaluate(() => {
        const el = document.querySelector('[data-testid="node-editor"]');
        el.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 229, which: 229, bubbles: true, cancelable: true, isComposing: true }),
        );
      });
      await sleep(250);
      ok(await page.$(T('node-editor')), '组字中的回车不应提交');
      eq(count(), n0, '组字中的回车不应建节点');

      // 选词完成后再回车：只建一个节点
      await imeEnd(page, ime, '张氏标定法');
      eq(await page.inputValue(T('node-editor')), '张氏标定法', '选词后的标题');
      await page.keyboard.press('Enter');
      const created = await waitCreated(page, dir, '张氏标定法');
      eq(count(), n0 + 1, '只多建一个节点');
      eq(created.placement.parentId, s.ids.diag, '新主题的上级');

      // 取消一次新建
      await clickNode(page, s.ids.diag);
      await page.keyboard.press('Tab');
      await page.waitForSelector(T('node-editor'));
      await page.fill(T('node-editor'), '临时主题');
      await page.keyboard.press('Escape');
      await page.waitForSelector(T('node-editor'), { state: 'detached' });
      await sleep(250);
      eq(count(), n0 + 1, '取消后不留下孤立节点');
      eq(dirs(), d0 + 1, '取消后不留下空目录');
      ok(!findByTitle(dir, '临时主题'), '取消的标题不应落盘');
    },
  },

  {
    id: 'A05',
    title: '外部放入的文件先“未登记”，写完摘要确认登记后才进清单',
    async run(ctx) {
      const { dir, s } = sample(ctx);
      const monoDir = s.dirOf('mono');
      ctx.fx.writeFile(path.join(monoDir, '论文 A.pdf'), ctx.fx.makePdf(['Paper A']));
      ctx.fx.writeFile(path.join(monoDir, '论文 B.pdf'), ctx.fx.makePdf(['Paper B']));

      const { app, page } = await ctx.launch(dir);
      await searchGo(page, '单目标定');
      await page.waitForSelector(T('items-section'));
      const cat = () => ctx.fx.readCatalog(dir, s.ids.mono);
      const unregCard = (name) => '[data-testid="unregistered"][data-path="' + name + '"]';
      const unregCount = async () => Number((await page.textContent(T('filter-unregistered'))).replace('未登记', '').trim());

      // 目录里有、清单里没有：只出现在“未登记”，不写盘
      await waitFor(async () => (await unregCount()) === 2, '两篇 PDF 出现在未登记');
      eq((await page.textContent(T('filter-all'))).trim(), '附件 0', '附件标签计数');
      eq(cat().items.length, 0, '清单为空');
      await page.click(T('filter-unregistered'));
      await waitFor(async () => (await page.$$(T('unregistered'))).length === 2, '未登记列表两条');

      // 没写人工摘要不能登记
      ok(await page.isDisabled(unregCard('论文 A.pdf') + ' [data-testid="unregistered-register"]'), '未写摘要时不能确认登记');
      await page.fill(unregCard('论文 A.pdf') + ' [data-testid="unregistered-summary"]', SUMMARY);
      ok(!(await page.isDisabled(unregCard('论文 A.pdf') + ' [data-testid="unregistered-register"]')), '写完摘要后可以登记');
      await page.click(unregCard('论文 A.pdf') + ' [data-testid="unregistered-register"]');
      await waitFor(() => cat().items.length === 1, '确认登记后进清单');
      const first = cat().items[0];
      eq(first.path, '论文 A.pdf', '登记的是所选文件');
      eq(first.humanSummary, SUMMARY, '人工摘要随之落盘');
      eq(first.kind, 'file', '文件类型');
      await waitFor(async () => (await unregCount()) === 1, '未登记少一项');

      // 反复刷新：已登记的不重复，未登记的不自动登记
      for (let i = 0; i < 3; i += 1) {
        await page.click(T('refresh'));
        await sleep(200);
      }
      eq(cat().items.length, 1, '重复刷新不会重复登记');
      eq(await unregCount(), 1, '另一篇仍未登记');

      // 添加文件夹：只复制，不登记
      const src = path.join(ctx.dir, 'src', 'mono-demo');
      ctx.fx.writeFile(path.join(src, 'README.md'), '# 单目标定演示\n\n运行：python src/main.py\n');
      ctx.fx.writeFile(path.join(src, 'src', 'main.py'), 'print("ok")\n');
      ctx.fx.writeFile(path.join(src, 'src', 'board.py'), 'BOARD = 9\n');
      ctx.fx.writeFile(path.join(src, 'requirements.txt'), 'numpy\n');
      await stubOpenDialogs(app, [src]);
      await page.click(T('add-folder'));
      await waitFor(() => fs.existsSync(path.join(monoDir, 'mono-demo', 'src', 'main.py')), '文件夹已复制进主题目录');
      eq(cat().items.length, 1, '复制不登记');
      ok(fs.existsSync(path.join(src, 'README.md')), '原始来源文件保留');
      await waitFor(async () => (await unregCount()) === 2, '文件夹出现在未登记');

      // 文件夹按一个对象登记
      await page.click(T('filter-unregistered'));
      await page.waitForSelector(unregCard('mono-demo'));
      await page.fill(unregCard('mono-demo') + ' [data-testid="unregistered-summary"]', '单目标定演示工程。');
      await page.click(unregCard('mono-demo') + ' [data-testid="unregistered-register"]');
      await waitFor(() => cat().items.length === 2, '文件夹登记为一条');
      const proj = cat().items.find((i) => i.path === 'mono-demo');
      eq(proj.kind, 'project', '按项目登记');
      eq(proj.humanSummary, '单目标定演示工程。', '摘要落盘');
      eq((await page.$$(T('item'))).length, 2, '右栏两条记录');
      eq((await page.$$(T('chip-summarized'))).length, 2, '已登记的都有人工摘要');
      await page.click(itemCard(proj.id) + ' [data-testid="item-tree-toggle"]');
      await page.waitForSelector('[data-testid="tree-row"][data-rel="README.md"]');
      await page.click('[data-testid="tree-row"][data-rel="src"] button[aria-label="展开或收起"]');
      await page.waitForSelector('[data-testid="tree-row"][data-rel="src/main.py"]');

      const ids2 = cat().items.map((i) => i.id);
      eq(new Set(ids2).size, 2, '条目 ID 互不相同');
      await page.click(T('refresh'));
      await sleep(200);
      eq(cat().items.map((i) => i.id), ids2, '刷新后 ID 不变');
      for (const it of cat().items) eq(it.aiSummary, null, 'AI 摘要为空');
    },
  },

  {
    id: 'A06',
    title: '人工摘要与备注跨重启保留；替换 PDF 内容不算变化',
    async run(ctx) {
      const { dir, s } = sample(ctx);
      const e1 = await ctx.launch(dir);
      let page = e1.page;
      await searchGo(page, '双目标定');
      const paper = ctx.fx.readCatalog(dir, s.ids.stereo).items.find((i) => i.path === '双目标定论文.pdf');
      const card = itemCard(paper.id);
      const item = () => ctx.fx.readCatalog(dir, s.ids.stereo).items.find((i) => i.id === paper.id);

      await page.fill(card + ' [data-testid="item-summary"]', SUMMARY);
      await page.locator(card + ' [data-testid="item-summary"]').blur();
      await waitFor(() => item().humanSummary === SUMMARY, '摘要落盘');
      await page.fill(card + ' [data-testid="item-notes"]', NOTES);
      await page.locator(card + ' [data-testid="item-notes"]').blur();
      await waitFor(() => item().notes === NOTES, '备注落盘');
      eq((await page.textContent(card + ' [data-testid="chip-summarized"]')).trim(), '已整理', '写完摘要后标为已整理');

      await ctx.close(e1);
      const e2 = await ctx.launch(dir);
      page = e2.page;
      await searchGo(page, '双目标定');
      eq(await page.inputValue(card + ' [data-testid="item-summary"]'), SUMMARY, '重开后摘要可读');
      eq(await page.inputValue(card + ' [data-testid="item-notes"]'), NOTES, '重开后备注可读');

      // 替换为新版：只认名称和类型，不提示复核
      ctx.fx.writeFile(s.fileOf('stereo', '双目标定论文.pdf'), ctx.fx.makePdf(['Page 1: v2', 'Page 2: v2', 'Page 3: v2']));
      await page.click(T('refresh'));
      await sleep(400);
      ok(!(await page.$(card + ' [data-testid="chip-changed"]')), '不再提示内容有变');
      eq(await page.inputValue(card + ' [data-testid="item-summary"]'), SUMMARY, '替换后摘要保留');
      eq(await page.inputValue(card + ' [data-testid="item-notes"]'), NOTES, '替换后备注保留');
      eq(ctx.fx.readCatalog(dir, s.ids.stereo).items.length, 1, '条目仍在清单里');
      eq((await page.textContent(T('filter-unregistered'))).trim(), '未登记 0', '替换内容不产生未登记条目');
      for (const it of ctx.fx.readCatalog(dir, s.ids.stereo).items) eq(it.aiSummary, null, 'AI 摘要为空');
      eq(
        e2.requests.filter((u) => /^https?:/i.test(u)),
        [],
        '没有调用任何外部生成服务',
      );
    },
  },

  {
    id: 'A07',
    title: '跨方向拖动与插入线，子树、路径、引用保持有效',
    async run(ctx) {
      const { dir, s } = sample(ctx);
      const { page } = await ctx.launch(dir);
      const before = s.node('stereo');
      const kidsBefore = childrenOf(dir, s.ids.stereo).map((n) => n.id);
      eq(kidsBefore.length, 3, '被拖动的主题带三个子节点');
      const paperAbs = s.fileOf('stereo', '双目标定论文.pdf');
      const linksBefore = JSON.stringify(before.links);

      // 第一次：跨方向拖到 YOLO 目标检测中央
      let tag = '';
      await drag(page, center(await nodeBox(page, s.ids.stereo)), center(await nodeBox(page, s.ids.yolo)), {
        expect: 'drop-child',
        beforeUp: async () => {
          tag = (await page.textContent(T('drop-child'))).trim();
        },
      });
      eq(tag, '作为子主题', '中央高亮的提示');
      await waitFor(() => s.node('stereo').placement.parentId === s.ids.yolo, '上级更新为 YOLO 目标检测');
      const yoloKids = childrenOf(dir, s.ids.yolo).map((n) => n.id);
      eq(yoloKids[yoloKids.length - 1], s.ids.stereo, '排在新上级的子主题末尾');
      eq(childrenOf(dir, s.ids.stereo).map((n) => n.id), kidsBefore, '子树内部关系保留');
      eq(s.node('stereo').id, before.id, 'ID 不变');
      ok(fs.existsSync(paperAbs), '论文路径仍有效');
      eq(JSON.stringify(s.node('stereo').links), linksBefore, '跨主题引用保留');

      // 第二次：插到两个同级方向之间
      const ins = await insertPoint(page);
      await drag(page, center(await nodeBox(page, s.ids.stereo)), ins.point, {
        expect: 'drop-insert',
        beforeUp: async () => {
          tag = (await page.textContent(T('drop-insert'))).trim();
        },
      });
      eq(tag, '插入到这里', '插入线的提示');
      await waitFor(() => s.node('stereo').placement.parentId === s.ids.root, '进入所示上级');
      const rootKids = childrenOf(dir, s.ids.root);
      const order = (id) => rootKids.find((n) => n.id === id).placement.order;
      ok(order(ins.prev.id) < order(s.ids.stereo) && order(s.ids.stereo) < order(ins.target.id), '排序按插入线位置更新');
      eq(childrenOf(dir, s.ids.stereo).map((n) => n.id), kidsBefore, '第二次拖动后子树仍保留');
      ok(fs.existsSync(paperAbs), '第二次拖动后论文路径仍有效');

      // 每次拖动分别可撤销
      await page.keyboard.press('Control+z');
      await waitFor(() => s.node('stereo').placement.parentId === s.ids.yolo, '撤销第二次拖动');
      await page.keyboard.press('Control+z');
      await waitFor(() => {
        const p = s.node('stereo').placement;
        return p.kind === 'child' && p.parentId === s.ids.ff && p.order === before.placement.order;
      }, '撤销第一次拖动，回到原上级和原顺序');
      eq(childrenOf(dir, s.ids.stereo).map((n) => n.id), kidsBefore, '撤销后子树不变');
      ok(fs.existsSync(paperAbs), '撤销后论文仍在');
    },
  },

  {
    id: 'A08',
    title: '拖向自己的后代与 Esc 取消都不改变任何状态',
    async run(ctx) {
      const { dir, s } = sample(ctx);
      const { page } = await ctx.launch(dir);
      const before = treeHash(dir);
      const journal = ctx.fx.readJournal(dir);
      const linksBefore = JSON.stringify(s.node('cal').links);

      // 拖向自己的后代
      await drag(page, center(await nodeBox(page, s.ids.cal)), center(await nodeBox(page, s.ids.mono)), { expect: 'drop-invalid' });
      await sleep(300);
      eq(s.node('cal').placement.parentId, s.ids.root, '松手后回到起点');

      // 拖动途中按 Esc
      const from = center(await nodeBox(page, s.ids.cal));
      const to = center(await nodeBox(page, s.ids.yolo));
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(from.x + 8, from.y + 8, { steps: 3 });
      await page.mouse.move(to.x, to.y, { steps: 12 });
      await page.waitForSelector(T('drop-child'));
      await page.keyboard.press('Escape');
      await page.waitForSelector(T('drag-ghost'), { state: 'detached' });
      await page.mouse.up();
      await toastHas(page, '已取消拖动');

      eq(treeHash(dir), before, '磁盘文件不变');
      eq(ctx.fx.readJournal(dir).undo.length, journal.undo.length, '撤销历史不变');
      eq(ctx.fx.readJournal(dir).redo.length, journal.redo.length, '重做历史不变');
      eq(s.node('cal').placement.parentId, s.ids.root, '原位置不变');
      eq(JSON.stringify(s.node('cal').links), linksBefore, '关系不变');
    },
  },

  {
    id: 'A09',
    title: '纯文字父主题连同资料型后代整支进回收站',
    async run(ctx) {
      const { dir, s } = sample(ctx);
      const { page } = await ctx.launch(dir);
      await clickNode(page, s.ids.slam);
      await page.keyboard.press('Delete');
      await waitFor(() => s.node('slam').placement.kind === 'trash', '整支进入回收站');
      await toastHas(page, '4 个主题，1 个资料目录');
      const manifests = ctx.fx.readTrash(dir);
      eq(manifests.length, 1, '一个回收块');
      eq(manifests[0].branchRootId, s.ids.slam, '块的分支根');
      eq(manifests[0].previousPlacement.parentId, s.ids.ff, '清单记录原位置');

      const ns = await canvasNodes(page);
      for (const id of [s.ids.slam, s.ids.loop, s.ids.vo, s.ids.feat]) ok(!ns.some((n) => n.id === id), '主题应退出主图：' + id);

      // 站内可展开到每个后代
      await openTrash(page);
      await page.waitForSelector(trashBlock(s.ids.slam));
      await page.waitForSelector('[data-testid="trash-row"][data-node-id="' + s.ids.loop + '"]');
      await page.waitForSelector('[data-testid="trash-row"][data-node-id="' + s.ids.vo + '"]');
      ok(!(await page.$('[data-testid="trash-row"][data-node-id="' + s.ids.feat + '"]')), '深层后代默认收起');
      await page.click('[data-testid="trash-row"][data-node-id="' + s.ids.vo + '"] button[aria-label="展开或收起"]');
      await page.waitForSelector('[data-testid="trash-row"][data-node-id="' + s.ids.feat + '"]');

      // 打开原文件
      await page.click('[data-testid="trash-row"][data-node-id="' + s.ids.vo + '"]');
      eq(await topicTitle(page), '视觉里程计', '选中回收站中的主题');
      eq(await topicLevel(page), '在回收站中', '层级提示');
      await page.click(T('item') + ' [data-testid="item-title"]');
      await page.waitForSelector(T('preview-text'));
      includes(await page.textContent(T('preview-text')), '视觉里程计', '原文件可打开');

      // 常规搜索不会把它当作活动分支
      eq((await search(page, '视觉里程计')).length, 0, '常规搜索不含回收站');
      await page.check(T('search-include-trash'));
      await page.waitForSelector(T('search-hit'));
      includes(await page.textContent(T('search-hit')), '在回收站中', '包含回收站时标明');
      await page.keyboard.press('Escape');
    },
  },

  {
    id: 'A10',
    title: '删除后撤销再重做',
    async run(ctx) {
      const { dir, s } = sample(ctx);
      const { page } = await ctx.launch(dir);
      const orderBefore = s.node('slam').placement.order;
      await clickNode(page, s.ids.slam);
      await page.keyboard.press('Delete');
      await waitFor(() => s.node('slam').placement.kind === 'trash', '移入回收站');
      const trashId = s.node('slam').placement.trashId;

      await page.keyboard.press('Control+z');
      await waitFor(() => s.node('slam').placement.kind === 'child', '撤销后回到主图');
      eq(s.node('slam').placement.parentId, s.ids.ff, '原上级');
      eq(s.node('slam').placement.order, orderBefore, '原顺序');
      eq(s.node('loop').placement.parentId, s.ids.slam, '回环检测的上级');
      eq(s.node('vo').placement.parentId, s.ids.slam, '视觉里程计的上级');
      eq(s.node('feat').placement.parentId, s.ids.vo, '特征匹配的上级');
      eq(ctx.fx.readTrash(dir).length, 0, '回收块退出列表');

      await searchGo(page, '视觉里程计');
      await page.click(T('item') + ' [data-testid="item-title"]');
      await page.waitForSelector(T('preview-text'));
      includes(await page.textContent(T('preview-text')), '视觉里程计', '原资料可读');

      await page.keyboard.press('Control+Shift+z');
      await waitFor(() => s.node('slam').placement.kind === 'trash', '重做后回到回收站');
      eq(s.node('slam').placement.trashId, trashId, '同一个回收块');
      eq(ctx.fx.readTrash(dir).length, 1, '只产生对应的回收块');
      eq(ctx.fx.readTrash(dir)[0].branchRootId, s.ids.slam, '块根');
    },
  },

  {
    id: 'A11',
    title: '回收块拖到空白成为自由分支，重开后再挂接',
    async run(ctx) {
      const { dir, s } = sample(ctx);
      const e1 = await ctx.launch(dir);
      let page = e1.page;
      await clickNode(page, s.ids.slam);
      await page.keyboard.press('Delete');
      await waitFor(() => s.node('slam').placement.kind === 'trash', '移入回收站');
      await openTrash(page);
      await page.waitForSelector(trashBlock(s.ids.slam));

      // 整块拖到空白画布
      const head = await page.locator(trashBlock(s.ids.slam) + ' .block-main').boundingBox();
      const spot = await emptySpot(page);
      await drag(page, center(head), spot, { expect: 'drop-free' });
      await waitFor(() => s.node('slam').placement.kind === 'free', '成为自由分支');
      const pos = s.node('slam').placement;
      eq(ctx.fx.readTrash(dir).length, 0, '回收块退出列表');
      await toastHas(page, '已从回收站取回');

      await ctx.close(e1);
      const e2 = await ctx.launch(dir);
      page = e2.page;
      eq(s.node('slam').placement, pos, '重开后自由分支仍在原画布位置');
      await closeTrash(page);
      await clickNode(page, s.ids.slam);
      eq(await topicLevel(page), '未挂接', '显示未挂接');
      includes(await page.textContent('[data-canvas] [data-node-id="' + s.ids.slam + '"]'), '未挂接', '画布上标出未挂接');
      ok((await canvasNodes(page)).find((n) => n.id === s.ids.slam).free, '自由分支的轮廓');

      // 再拖到另一个主题中央
      await drag(page, center(await nodeBox(page, s.ids.slam)), center(await nodeBox(page, s.ids.camera)), { expect: 'drop-child' });
      await waitFor(() => s.node('slam').placement.parentId === s.ids.camera, '挂接到 Camera 光电成像');
      eq(await topicLevel(page), '第 2 级', '出现全库层级');
      await focusNode(page, s.ids.slam, 'SLAM');
      eq(await crumbs(page), ['感知工程师面试', 'Camera 光电成像', 'SLAM'], '出现全库路径');
      eq(await levelText(page), '第 2 级', '聚焦后的全库层级');

      // 选定目标后也可直接从回收站一步挂接
      await page.click(T('btn-overview'));
      await page.waitForFunction(() => document.querySelector('[data-testid="crumb"].current')?.textContent === '感知工程师面试');
      await clickNode(page, s.ids.small);
      await page.keyboard.press('Delete');
      await waitFor(() => s.node('small').placement.kind === 'trash', '再回收一个分支');
      await openTrash(page);
      await page.waitForSelector(trashBlock(s.ids.small));
      const head2 = await page.locator(trashBlock(s.ids.small) + ' .block-main').boundingBox();
      await drag(page, center(head2), center(await nodeBox(page, s.ids.ros)), { expect: 'drop-child' });
      await waitFor(() => s.node('small').placement.parentId === s.ids.ros, '一步挂接到 ROS 软件通信');
      eq(ctx.fx.readTrash(dir).length, 0, '回收站清空');
    },
  },

  {
    id: 'A12',
    title: '永久删除：先取消可继续浏览，确认后清除块与独占资料',
    async run(ctx) {
      const { dir, s } = sample(ctx);
      const { page } = await ctx.launch(dir);
      const voFolder = s.node('vo').folder;
      await clickNode(page, s.ids.slam);
      await page.keyboard.press('Delete');
      await waitFor(() => s.node('slam').placement.kind === 'trash', '移入回收站');
      await openTrash(page);

      await page.click(trashBlock(s.ids.slam) + ' [data-testid="purge-open"]');
      await page.waitForSelector(T('purge-summary'));
      const summary = await page.textContent(T('purge-summary'));
      includes(summary, 'SLAM', '分支名');
      includes(summary, '4 个主题', '主题数');
      includes(summary, '1 个资料目录', '资料目录数');
      includes(summary, 'App 内不可撤销', '不可撤销说明');
      await page.click(T('purge-toggle-paths'));
      const paths = await page.textContent(T('purge-paths'));
      includes(paths, voFolder, '列出资料目录');
      includes(paths, '里程计笔记.md', '列出资料条目');

      // 先取消
      await page.click(T('purge-cancel'));
      await page.waitForSelector(T('purge-dialog'), { state: 'detached' });
      ok(fs.existsSync(s.fileOf('vo', '里程计笔记.md')), '取消后资料仍在');
      eq(ctx.fx.readTrash(dir).length, 1, '取消后回收块仍在');
      await page.click('[data-testid="trash-row"][data-node-id="' + s.ids.vo + '"]');
      await page.click(T('item') + ' [data-testid="item-title"]');
      await page.waitForSelector(T('preview-text'));
      includes(await page.textContent(T('preview-text')), '视觉里程计', '取消后资料仍可浏览');

      // 再确认
      await page.click(trashBlock(s.ids.slam) + ' [data-testid="purge-open"]');
      await page.waitForSelector(T('purge-confirm'));
      ok(!(await page.$(T('purge-blocked'))), '无其他引用时不被阻止');
      await page.click(T('purge-confirm'));
      await waitFor(() => ctx.fx.readTrash(dir).length === 0, '回收块被清除');
      for (const id of [s.ids.slam, s.ids.loop, s.ids.vo, s.ids.feat]) ok(!fs.existsSync(path.join(dir, 'nodes', id + '.json')), '节点记录已清除：' + id);
      ok(!fs.existsSync(path.join(dir, voFolder)), '资料目录已清除');

      // 依赖已清除内容的旧撤销记录失效
      await page.keyboard.press('Control+z');
      await toastHas(page, '失效');
      ok(!findByTitle(dir, 'SLAM'), '撤销不会恢复已永久删除的内容');
    },
  },

  {
    id: 'A13',
    title: '仍被引用的原文阻止永久清除，库外目标不被删除',
    async run(ctx) {
      const { dir, s } = sample(ctx);
      const { page } = await ctx.launch(dir);
      const paper = ctx.fx.readCatalog(dir, s.ids.zhang).items.find((i) => i.path === '标定论文.pdf');
      const paperAbs = s.fileOf('zhang', '标定论文.pdf');

      // 另一个主题引用这份原文
      await searchGo(page, '双目标定');
      await page.click(T('add-reference'));
      await page.waitForSelector(T('reference-dialog'));
      await page.fill(T('reference-query'), '标定论文');
      await page.click('[data-testid="reference-item"][data-item-id="' + paper.id + '"]');
      await page.waitForSelector(T('reference-dialog'), { state: 'detached' });
      await waitFor(
        () => ctx.fx.readCatalog(dir, s.ids.stereo).items.some((i) => i.kind === 'reference' && i.targetResourceId === paper.id),
        '引用已登记',
      );

      // 张正友标定登记一个库外资源
      await searchGo(page, '张正友标定');
      const outside = path.join(ctx.dir, 'outside', '外部论文.pdf');
      ctx.fx.writeFile(outside, ctx.fx.makePdf(['outside']));
      await page.click(T('add-external'));
      await page.fill(T('external-path'), outside);
      await page.fill(T('external-title'), '外部论文');
      await page.click(T('external-save'));
      await page.waitForSelector(T('external-dialog'), { state: 'detached' });
      await waitFor(() => ctx.fx.readCatalog(dir, s.ids.zhang).items.some((i) => i.kind === 'external'), '外部资源已登记');

      // 回收张正友标定并发起永久清除
      await clickNode(page, s.ids.zhang);
      await page.keyboard.press('Delete');
      await waitFor(() => s.node('zhang').placement.kind === 'trash', '移入回收站');
      await openTrash(page);
      await page.click(trashBlock(s.ids.zhang) + ' [data-testid="purge-open"]');
      await page.waitForSelector(T('purge-blocked'));
      const blocked = await page.textContent(T('purge-blocked'));
      includes(blocked, '标定论文', '指出被引用的原文');
      includes(blocked, '双目标定', '指出引用位置');
      ok(await page.isDisabled(T('purge-confirm')), '确认按钮不可用');
      ok(fs.existsSync(paperAbs), '被引用的原文未被删除');
      ok(fs.existsSync(outside), '库外目标未被删除');
      await page.click(T('purge-cancel'));

      // 解除引用后再清除
      await searchGo(page, '双目标定');
      const ref = ctx.fx.readCatalog(dir, s.ids.stereo).items.find((i) => i.kind === 'reference');
      await page.click(itemCard(ref.id) + ' [data-testid="item-remove"]');
      await waitFor(() => !ctx.fx.readCatalog(dir, s.ids.stereo).items.some((i) => i.id === ref.id), '引用已解除');
      await page.click(trashBlock(s.ids.zhang) + ' [data-testid="purge-open"]');
      await page.waitForSelector(T('purge-confirm'));
      ok(!(await page.$(T('purge-blocked'))), '解除引用后不再阻止');
      await page.click(T('purge-confirm'));
      await waitFor(() => ctx.fx.readTrash(dir).length === 0, '回收块被清除');
      ok(!fs.existsSync(paperAbs), '独占的原文已清除');
      ok(fs.existsSync(outside), '库外目标仍保留');
    },
  },

  {
    id: 'A14',
    title: '撤销创建时保留后来放入的论文，并在回收站给出提示',
    async run(ctx) {
      const { dir, s } = sample(ctx);
      const { page } = await ctx.launch(dir);
      await clickNode(page, s.ids.diag);
      await page.keyboard.press('Tab');
      await typeDraft(page, '临时主题');
      const n = await waitCreated(page, dir, '临时主题');
      const folder = path.join(dir, n.folder);

      // 从资源管理器放入论文：只算未登记，不写清单
      ctx.fx.writeFile(path.join(folder, '后来放入的论文.pdf'), ctx.fx.makePdf(['late paper']));
      await page.click(T('refresh'));
      await waitFor(async () => (await page.textContent(T('filter-unregistered'))).trim() === '未登记 1', '论文出现在未登记');
      eq(ctx.fx.readCatalog(dir, n.id).items.length, 0, '没有自动登记');

      // 在画布撤销创建
      await clickNode(page, n.id);
      await page.keyboard.press('Control+z');
      await waitFor(() => ctx.fx.readNode(dir, n.id).placement.kind === 'trash', '撤销改为移入回收站');
      await toastHas(page, '已改为移入回收站');
      ok(!(await canvasNodes(page)).some((x) => x.id === n.id), '主图恢复到创建前');
      ok(fs.existsSync(path.join(folder, '后来放入的论文.pdf')), '论文文件保留');

      // 在回收站找到并打开
      await openTrash(page);
      await page.waitForSelector(trashBlock(n.id));
      await page.click(trashBlock(n.id) + ' .block-main');
      eq(await topicTitle(page), '临时主题', '选中回收块根');
      await page.click(T('filter-unregistered'));
      await page.waitForSelector('[data-testid="unregistered"][data-path="后来放入的论文.pdf"]');
      await page.click('[data-testid="unregistered"][data-path="后来放入的论文.pdf"] [data-testid="unregistered-preview"]');
      await pdfReady(page);
    },
  },

  {
    id: 'A15',
    title: '保存中断可恢复，目录改名按 ID 重新关联，同 ID 候选人工选择',
    async run(ctx) {
      const fx = ctx.fx;

      // (1) 保存中断
      {
        const { dir, s } = sample(ctx, 'crash');
        const r = fx.simulateCrash(dir, s.ids.stereo);
        ok(r.crashed, '模拟中断已触发');
        eq(fx.readNode(dir, s.ids.stereo).placement.kind, 'trash', '中断前已写出的部分');
        eq(fx.readTrash(dir).length, 0, '回收清单尚未写出');
        ok(fx.readJournal(dir).pending, '日志里留着未完成的操作');
        const { page } = await ctx.launch(dir);
        await toastHas(page, '已补完上次中断的保存');
        eq(fx.readTrash(dir).length, 1, '操作已补完');
        eq(fx.readTrash(dir)[0].branchRootId, s.ids.stereo, '补完的是同一操作');
        eq(fx.readJournal(dir).pending, null, '日志已确认完成');
        eq(fx.readJournal(dir).undo.length, 1, '补完后可撤销');
        await openTrash(page);
        await page.waitForSelector(trashBlock(s.ids.stereo));
      }

      // (2) 资料目录被外部改名
      {
        const { dir, s } = sample(ctx, 'renamed');
        const oldFolder = s.node('zhang').folder;
        const newFolder = 'topics/' + s.ids.zhang + '__论文与代码';
        fs.renameSync(path.join(dir, oldFolder), path.join(dir, newFolder));
        const { page } = await ctx.launch(dir);
        eq(fx.readNode(dir, s.ids.zhang).folder, newFolder, '按唯一 ID 重新关联');
        await searchGo(page, '张正友标定');
        ok(!(await page.$(T('folder-missing'))), '资料面板正常');
        eq((await page.$$(T('item'))).length, 3, '资料条目保留');
        const paper = fx.readCatalog(dir, s.ids.zhang).items.find((i) => i.path === '标定论文.pdf');
        includes(paper.humanSummary, '平面标定板', '人工摘要保全');
        await page.click(itemCard(paper.id) + ' [data-testid="item-title"]');
        await pdfReady(page);
        await page.click(T('btn-health'));
        await page.waitForSelector('[data-testid="problem"][data-code="folder-relocated"]');
      }

      // (3) 两个目录带相同 ID
      {
        const { dir, s } = sample(ctx, 'ambiguous');
        const folder = s.node('zhang').folder;
        const copy = folder + '-副本';
        fs.cpSync(path.join(dir, folder), path.join(dir, copy), { recursive: true });
        const { page } = await ctx.launch(dir);
        await page.click(T('btn-health'));
        await page.waitForSelector('[data-testid="problem"][data-code="folder-ambiguous"]');
        eq((await page.$$(T('fix-candidate'))).length, 2, '列出两个候选');
        // 人工选择其中一个
        await page.click(T('fix-candidate') + ':has-text("副本")');
        await waitFor(() => fx.readNode(dir, s.ids.zhang).folder === copy, '人工选择后重新关联');
        await page.waitForFunction(
          (name) => document.querySelector('[data-testid="problem"][data-code="folder-ambiguous"]')?.textContent?.includes('当前绑定 ' + name),
          path.basename(copy),
        );
        await page.keyboard.press('Escape');
        await page.waitForSelector(T('health-panel'), { state: 'detached' });
        await searchGo(page, '张正友标定');
        ok(!(await page.$(T('folder-missing'))), '选定后目录可用');
        ok(await page.$(T('topic-problem')), '仍提示存在另一个同 ID 的目录');
        eq((await page.$$(T('item'))).length, 3, '资料条目保留');
        const paper = fx.readCatalog(dir, s.ids.zhang).items.find((i) => i.path === '标定论文.pdf');
        includes(paper.humanSummary, '平面标定板', '人工摘要保全');
        ok(fs.existsSync(path.join(dir, copy, '标定论文.pdf')), '原文件保全');
      }
    },
  },

  {
    id: 'A16',
    title: 'Git 交接：乙取回甲归档的分支，撤销只作用于自己的拖动',
    async run(ctx) {
      const fx = ctx.fx;
      const dirA = path.join(ctx.dir, 'jia');
      const dirB = path.join(ctx.dir, 'yi');
      const s = fx.buildSample(dirA);
      const e1 = await ctx.launch(dirA);
      await clickNode(e1.page, s.ids.stereo);
      await e1.page.keyboard.press('Delete');
      await waitFor(() => s.node('stereo').placement.kind === 'trash', '甲把双目标定整支回收');
      await ctx.close(e1);
      const hashA = treeHash(dirA);

      // 甲提交并推送（用提交表示推送），乙拉取
      const env = {
        ...process.env,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_SYSTEM: '/dev/null',
        GIT_AUTHOR_NAME: '甲',
        GIT_AUTHOR_EMAIL: 'jia@example.com',
        GIT_COMMITTER_NAME: '甲',
        GIT_COMMITTER_EMAIL: 'jia@example.com',
      };
      const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, stdio: 'pipe' }).toString();
      const useGit = hasGit();
      if (useGit) {
        git(dirA, 'init', '-b', 'main');
        git(dirA, 'add', '-A');
        git(dirA, 'commit', '-m', '回收双目标定');
        git(ctx.dir, 'clone', dirA, dirB);
      } else {
        fx.copyLibrary(dirA, dirB);
      }
      ok(!fs.existsSync(path.join(dirB, '.local')), '.local 不随库交接');

      // 乙打开回收站，能打开甲归档的同一篇论文
      const e2 = await ctx.launch(dirB);
      const page = e2.page;
      await openTrash(page);
      await page.waitForSelector(trashBlock(s.ids.stereo));
      await page.click(trashBlock(s.ids.stereo) + ' .block-main');
      eq(await topicTitle(page), '双目标定', '选中回收块根');
      const paper = fx.readCatalog(dirB, s.ids.stereo).items.find((i) => i.path === '双目标定论文.pdf');
      await page.click(itemCard(paper.id) + ' [data-testid="item-title"]');
      await pdfReady(page);

      // 将整块拖到 FF Stereo。指针从回收站穿过画布左边缘，路过边缘带不应让画布平移。
      const viewBefore = await page.$eval('[data-canvas] g[transform]', (el) => el.getAttribute('transform'));
      const head = await page.locator(trashBlock(s.ids.stereo) + ' .block-main').boundingBox();
      await drag(page, center(head), center(await nodeBox(page, s.ids.ff)), {
        expect: 'drop-child',
        beforeUp: async () => {
          const viewNow = await page.$eval('[data-canvas] g[transform]', (el) => el.getAttribute('transform'));
          eq(viewNow, viewBefore, '拖动路过画布边缘时画布不应平移');
        },
      });
      await waitFor(() => fx.readNode(dirB, s.ids.stereo).placement.parentId === s.ids.ff, '父主题正确');
      eq(fx.readTrash(dirB).length, 0, '回收块退出列表');

      // 再按一次 Ctrl+Z：回到该回收块
      await page.keyboard.press('Control+z');
      await waitFor(() => fx.readNode(dirB, s.ids.stereo).placement.kind === 'trash', '撤销后回到回收块');
      await page.waitForSelector(trashBlock(s.ids.stereo));

      // 乙的撤销只作用于自己的拖动
      const j = fx.readJournal(dirB);
      eq(j.undo.length, 0, '没有别的可撤销操作');
      eq(j.redo.length, 1, '重做栈里只有自己的拖动');
      eq(j.redo[0].type, 'restore', '记录类型');
      eq(fx.readJournal(dirA).undo.length, 1, '甲的撤销历史不受影响');
      eq(treeHash(dirA), hashA, '甲的库不受影响');
      if (useGit) eq(git(dirB, 'status', '--porcelain'), '', '乙的工作区回到甲提交的状态');
    },
  },

  {
    id: 'A17',
    title: '按英文别名搜索，从论文到代码案例，深层主题与大量源码不挤满总览',
    async run(ctx) {
      const { dir, s } = sample(ctx);
      const { page } = await ctx.launch(dir);

      // 搜索概念的英文别名
      const hits = await search(page, 'Zhang calibration');
      const topicHit = hits.find((h) => h.kind === 'topic' && h.nodeId === s.ids.zhang);
      ok(topicHit, '按英文别名定位到主题');
      includes(topicHit.text, '别名：Zhang calibration', '命中的字段');
      await page.keyboard.press('Enter');
      await page.waitForSelector(T('search-panel'), { state: 'detached' });
      eq(await topicTitle(page), '张正友标定', '定位到同一主题');

      // 同一主题的资料条目
      const itemHits = await search(page, 'calibration-demo');
      ok(
        itemHits.some((h) => h.kind === 'item' && h.nodeId === s.ids.zhang),
        '按名称定位到资料条目',
      );
      await page.keyboard.press('Escape');

      // 从结果去论文，按章节记下定位
      const paper = ctx.fx.readCatalog(dir, s.ids.zhang).items.find((i) => i.path === '标定论文.pdf');
      await page.click(itemCard(paper.id) + ' [data-testid="item-title"]');
      await pdfReady(page);
      await page.click(T('pdf-next'));
      await page.waitForFunction(() => document.querySelector('[data-testid="pdf-page"]').value === '2');
      await page.click(T('record-page'));
      await waitFor(
        () => ctx.fx.readCatalog(dir, s.ids.zhang).items.find((i) => i.id === paper.id).source?.locator === '第 2 页',
        '按章节记下定位',
      );

      // 再从论文回看代码案例：按项目入口继续学习
      await page.click(T('preview-close'));
      const demo = ctx.fx.readCatalog(dir, s.ids.zhang).items.find((i) => i.kind === 'project');
      await page.click(itemCard(demo.id) + ' [data-testid="item-tree-toggle"]');
      await page.waitForSelector('[data-testid="tree-row"][data-rel="README.md"]');
      await page.click('[data-testid="tree-row"][data-rel="README.md"] .tree-name');
      await page.waitForSelector(T('preview-text'));
      includes(await page.textContent(T('preview-text')), '平面标定演示工程', '打开项目入口');

      // 深层主题与大量源码不会挤满总览
      await page.keyboard.press('Control+Home');
      await page.waitForFunction(() => document.querySelector('[data-testid="crumb"].current')?.textContent === '感知工程师面试');
      const ns = await canvasNodes(page);
      for (const id of [s.ids.zhang, s.ids.vo, s.ids.feat, s.ids.loop, s.ids.epipolar, s.ids.disparity, s.ids.depth]) {
        ok(!ns.some((n) => n.id === id), '深层主题不出现在总览：' + id);
      }
      ok(ns.length <= 16, '总览节点数应保持精简，实际 ' + ns.length);
      eq(ctx.fx.readCatalog(dir, s.ids.recon).items.length, 1, '大量源码只占一条记录');
      await searchGo(page, '三维重建');
      await page.click(T('item') + ' [data-testid="item-tree-toggle"]');
      await page.waitForSelector('[data-testid="tree-row"][data-rel="src"]');
      const rows = await page.$$(T('tree-row'));
      ok(rows.length <= 4, '文件树按需只列一层，实际 ' + rows.length);
    },
  },

  {
    id: 'A18',
    title: '整库复制到别处后结构、摘要、回收块可读，缺失的外部依赖有提示',
    async run(ctx) {
      const fx = ctx.fx;
      const { dir, s } = sample(ctx, 'origin');
      const copy = path.join(ctx.dir, 'other-disk', '感知面试库');
      const outside = path.join(ctx.dir, 'external', '外部论文.pdf');
      fx.writeFile(outside, fx.makePdf(['outside']));

      const e1 = await ctx.launch(dir);
      await searchGo(e1.page, '张正友标定');
      await e1.page.click(T('add-external'));
      await e1.page.fill(T('external-path'), outside);
      await e1.page.fill(T('external-title'), '外部论文');
      await e1.page.click(T('external-save'));
      await e1.page.waitForSelector(T('external-dialog'), { state: 'detached' });
      await waitFor(() => fx.readCatalog(dir, s.ids.zhang).items.some((i) => i.kind === 'external'), '外部资源已登记');
      await clickNode(e1.page, s.ids.small);
      await e1.page.keyboard.press('Delete');
      await waitFor(() => s.node('small').placement.kind === 'trash', '回收一个分支');
      await ctx.close(e1);

      // 整库复制到别处；另一台电脑上没有那份外部依赖
      fs.mkdirSync(path.dirname(copy), { recursive: true });
      fx.copyLibrary(dir, copy);
      fs.rmSync(outside, { force: true });

      const e2 = await ctx.launch(copy);
      const page = e2.page;
      const structure = (d) =>
        readNodes(d)
          .map((n) => ({ id: n.id, title: n.title, placement: n.placement, folder: n.folder }))
          .sort((a, b) => (a.id < b.id ? -1 : 1));
      eq(structure(copy), structure(dir), '分支结构一致');

      await openTrash(page);
      await page.waitForSelector(trashBlock(s.ids.small));

      await searchGo(page, '张正友标定');
      const paper = fx.readCatalog(copy, s.ids.zhang).items.find((i) => i.path === '标定论文.pdf');
      includes(paper.humanSummary, '平面标定板', '人工摘要可读');
      eq(await page.inputValue(itemCard(paper.id) + ' [data-testid="item-summary"]'), paper.humanSummary, '面板显示摘要');
      await page.click(itemCard(paper.id) + ' [data-testid="item-title"]');
      await pdfReady(page);

      // 缺失的外部依赖有可操作的提示
      const ext = fx.readCatalog(copy, s.ids.zhang).items.find((i) => i.kind === 'external');
      const card = itemCard(ext.id);
      eq((await page.textContent(card + ' [data-testid="chip-missing"]')).trim(), '库外文件不存在', '缺失提示');
      ok(await page.$(card + ' [data-testid="external-path-edit"]'), '提供改路径入口');
      const moved = path.join(ctx.dir, 'external', '重新定位的论文.pdf');
      fx.writeFile(moved, fx.makePdf(['relocated']));
      await page.fill(card + ' [data-testid="external-path-edit"]', moved);
      await page.keyboard.press('Enter');
      await page.waitForSelector(card + ' [data-testid="chip-missing"]', { state: 'detached' });
    },
  },

  {
    id: 'A19',
    title: '命令行写过的库与界面互相兼容：常用编辑、导读、外链、关系与整笔撤销',
    async run(ctx) {
      if (!fs.existsSync(path.join(ROOT, 'dist', 'cli', 'wmind.cjs'))) {
        execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'build-cli.mjs')], { cwd: ROOT, stdio: 'inherit' });
      }
      const { dir, s } = sample(ctx, 'lib');

      // (1) 界面先走一遍常用编辑：新建主题、回收一个分支
      const e1 = await ctx.launch(dir);
      await clickNode(e1.page, s.ids.mono);
      await e1.page.keyboard.press('Tab');
      await typeDraft(e1.page, '界面新建的主题');
      await waitCreated(e1.page, dir, '界面新建的主题');
      await clickNode(e1.page, s.ids.small);
      await e1.page.keyboard.press('Delete');
      await waitFor(() => s.node('small').placement.kind === 'trash', '回收一个分支');
      await ctx.close(e1);

      // (2) 桌面端关闭后，用命令行整批写入；ID 与 revision 都取自命令行
      const work = path.join(ctx.dir, 'work');
      const drafts = path.join(work, 'drafts');
      const other = path.join(ctx.dir, '另一个 工作目录');
      fs.mkdirSync(drafts, { recursive: true });
      fs.mkdirSync(other, { recursive: true });
      const status = wmindOk(['status', '--library', dir, '--json'], { cwd: other });
      const calHit = wmindOk(['search', '--query', 'Calibration', '--library', dir, '--json'], { cwd: other }).hits.find(
        (h) => h.kind === 'topic' && h.title.startsWith('Calibration'),
      );
      ok(calHit, '命令行能找到 Calibration 方向');
      const zhangHit = wmindOk(['search', '--query', '张正友标定', '--library', dir, '--json'], { cwd: other }).hits.find(
        (h) => h.kind === 'topic' && h.title === '张正友标定',
      );
      ok(zhangHit, '命令行能找到张正友标定');
      const batchId = 'e2e-a19-b1';
      fs.writeFileSync(path.join(drafts, '00-导读与结论.md'), A19_GUIDE, 'utf8');
      fs.writeFileSync(path.join(drafts, '姿态覆盖说明.md'), '# 姿态覆盖说明\n\n标定板姿态越多，约束越充分。\n', 'utf8');
      const batchFile = path.join(work, 'batch.json');
      fs.writeFileSync(
        batchFile,
        JSON.stringify(
          {
            schemaVersion: 1,
            batchId,
            libraryId: status.libraryId,
            baseRevision: status.revision,
            taskId: 'e2e-a19',
            operations: [
              {
                op: 'topic.create',
                ref: 'answer-topic',
                parent: { id: calHit.id },
                title: '命令行写入的主题',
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
                ref: 'note',
                topic: { ref: 'answer-topic' },
                sourcePath: 'drafts/姿态覆盖说明.md',
                title: '姿态覆盖说明',
                aiSummary: A19_SUMMARY_NOTE,
              },
              {
                op: 'resource.addExternal',
                ref: 'paper',
                topic: { ref: 'answer-topic' },
                url: 'https://doi.org/10.1109/34.888718',
                title: 'A Flexible New Technique for Camera Calibration',
                aiSummary: A19_SUMMARY_PAPER,
              },
              {
                op: 'link.add',
                from: { ref: 'answer-topic' },
                to: { id: zhangHit.id },
                type: 'requires',
                evidence: { ref: 'paper' },
                locator: '论文 §3.2',
                note: '需要先理解平面标定约束。',
              },
            ],
          },
          null,
          2,
        ) + '\n',
        'utf8',
      );
      const preview = wmindOk(['batch', 'preview', '--file', batchFile, '--library', dir, '--json'], { cwd: other });
      const receipt = wmindOk(
        ['batch', 'apply', '--file', batchFile, '--preview-token', preview.previewToken, '--library', dir, '--json'],
        { cwd: other },
      );
      eq(receipt.status, 'applied', '命令行整批写入');
      const topicId = receipt.refs['answer-topic'];
      const newFolder = path.join(dir, ctx.fx.readNode(dir, topicId).folder);

      // (3) 界面打开命令行写过的库
      const e2 = await ctx.launch(dir);
      const page = e2.page;
      const healthClass = await page.getAttribute(T('btn-health'), 'class');
      ok(!String(healthClass).includes('warn'), '库体检没有报告问题');

      await searchGo(page, '命令行写入的主题');
      eq(await topicTitle(page), '命令行写入的主题', '界面能打开命令行新建的主题');
      const cat = ctx.fx.readCatalog(dir, topicId);
      eq(cat.items.length, 3, '清单里有导读、文件与外链');

      const guide = cat.items.find((i) => i.path === '00-导读与结论.md');
      await page.click(itemCard(guide.id) + ' [data-testid="item-title"]');
      await page.waitForSelector(T('preview-text'));
      includes(await page.textContent(T('preview-text')), '一句话结论', '界面能打开导读与结论');
      await page.click(T('preview-close'));

      const ext = cat.items.find((i) => i.kind === 'external');
      await page.click(itemCard(ext.id) + ' [data-testid="item-title"]');
      await page.waitForSelector(T('preview-pane'));
      includes(await page.textContent(T('preview-pane')), 'https://doi.org/10.1109/34.888718', '界面能查看外链');
      await page.click(T('preview-close'));

      const note = cat.items.find((i) => i.title === '姿态覆盖说明');
      includes(await page.textContent(itemCard(note.id)), '【是什么】', '界面显示 AI 摘要');
      ok(await page.$(itemCard(note.id) + ' [data-testid="chip-todo"]'), '人工摘要为空时标为待写');
      eq(await page.inputValue(itemCard(note.id) + ' [data-testid="item-summary"]'), '', '人工摘要为空');

      const rows = await page.$$eval(T('link-row'), (els) => els.map((el) => el.textContent));
      ok(
        rows.some((t) => t.includes('先修') && t.includes('张正友标定') && t.includes('依据') && t.includes('论文 §3.2')),
        '界面显示带依据的关系',
      );

      // 原有资料与回收站照常
      await searchGo(page, '张正友标定');
      const paper = ctx.fx.readCatalog(dir, s.ids.zhang).items.find((i) => i.path === '标定论文.pdf');
      await page.click(itemCard(paper.id) + ' [data-testid="item-title"]');
      await pdfReady(page);
      await page.click(T('preview-close'));
      await openTrash(page);
      await page.waitForSelector(trashBlock(s.ids.small));
      await closeTrash(page);

      // (4) 撤销：命令行整批写入在界面里是一笔
      includes(await page.getAttribute(T('btn-undo'), 'title'), 'CLI 批次', '撤销按钮指向命令行那一批');
      await page.click(T('btn-undo'));
      await waitFor(() => !fs.existsSync(path.join(dir, 'nodes', topicId + '.json')), '一次撤销退回整批命令行写入');
      ok(!fs.existsSync(newFolder), '命令行建的目录已退回');
      await waitFor(async () => !(await canvasNodes(page)).some((n) => n.id === topicId), '画布上不再有命令行建的主题');

      // 再撤销一次：退回界面自己回收的分支
      await page.click(T('btn-undo'));
      await waitFor(() => s.node('small').placement.kind === 'child', '撤销回收');

      // 命令行能认出界面做的撤销
      const undone = wmindOk(['batch', 'get', '--id', batchId, '--library', dir, '--json'], { cwd: other });
      eq(undone.effectiveStatus, 'undone', '命令行认出界面撤销');
      eq(undone.diagnosis.code, 'undone-outside-cli', '诊断说明不是命令行撤的');

      // 重做两次：先恢复回收，再恢复命令行那一批
      await page.click(T('btn-redo'));
      await waitFor(() => s.node('small').placement.kind === 'trash', '重做回收');
      await page.click(T('btn-redo'));
      await waitFor(() => fs.existsSync(path.join(dir, 'nodes', topicId + '.json')), '重做恢复命令行那一批');
      const redone = wmindOk(['batch', 'get', '--id', batchId, '--library', dir, '--json'], { cwd: other });
      eq(redone.effectiveStatus, 'applied', '重做后命令行认出已应用');
      eq(redone.operationId, receipt.operationId, '仍是同一笔操作');
    },
  },
];
