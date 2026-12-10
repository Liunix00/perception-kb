import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Session } from '../../electron/core/session';
import type { ResourceItem } from '../../electron/core/types';
import { ROOT, byTitle, closeAll, newLibrary, put, readJson, titles, track } from './helpers';

after(() => closeAll());

function folderOf(session: Session, dir: string, id: string): string {
  const f = session.lib!.nodes.get(id)?.folder;
  if (!f) throw new Error('主题没有目录：' + id);
  return path.join(dir, f);
}

function addFolderTopic(session: Session, title: string, parentTitle = 'Calibration、线性代数与矩阵变换'): { id: string; title: string } {
  const parent = byTitle(session, parentTitle);
  return (session.addNode({ parentId: parent.id, title, storageType: 'folder' }) as any).node;
}

/** 写完人工摘要后确认登记，返回清单里的条目。 */
function register(session: Session, topicId: string, name: string, summary = '人工摘要'): ResourceItem {
  const res = session.registerItem(topicId, { path: name, humanSummary: summary }) as { itemId?: string } | null;
  const item = session.lib!.catalogs.get(topicId)!.items.find((i) => i.id === res?.itemId);
  if (!item) throw new Error('登记后找不到条目：' + name);
  return item;
}

/** 主题目录里尚未登记的条目名。 */
function unregisteredNames(session: Session, topicId: string): string[] {
  return (session.lib!.unregistered.get(topicId) ?? []).map((e) => e.path).sort();
}

test('A05 目录里的文件不自动登记：先出现在“未登记”，写完人工摘要确认后才进清单', () => {
  const { session, dir } = newLibrary();
  const topic = addFolderTopic(session, '张正友标定');
  const folder = folderOf(session, dir, topic.id);
  session.close();

  put(path.join(folder, '标定论文.pdf'), 'pdf-a');
  put(path.join(folder, '角点抖动.mp4'), 'mp4');
  put(path.join(folder, 'calibration-demo', 'README.md'), '# demo');
  put(path.join(folder, 'calibration-demo', 'src', 'main.py'), 'print(1)');

  const s2 = track(new Session());
  s2.open(dir);
  const cat = () => s2.lib!.catalogs.get(topic.id)!;
  // 目录里有、清单里没有：只派生“未登记”，不写盘
  assert.equal(cat().items.length, 0);
  assert.deepEqual(unregisteredNames(s2, topic.id), ['calibration-demo', '标定论文.pdf', '角点抖动.mp4'].sort());
  assert.equal(readJson(path.join(folder, 'catalog.json')).items.length, 0);
  // 反复刷新也不会登记
  s2.refresh();
  s2.refresh();
  assert.equal(cat().items.length, 0);
  assert.equal(unregisteredNames(s2, topic.id).length, 3);

  // 没写人工摘要不能登记；清单文件与不存在的文件也不能登记
  assert.throws(() => s2.registerItem(topic.id, { path: '标定论文.pdf', humanSummary: '   ' }), /人工摘要/);
  assert.throws(() => s2.registerItem(topic.id, { path: 'catalog.json', humanSummary: 'x' }), /清单|系统文件/);
  assert.throws(() => s2.registerItem(topic.id, { path: '不存在.pdf', humanSummary: 'x' }), /已经没有这个文件/);
  assert.equal(cat().items.length, 0);

  const paper = register(s2, topic.id, '标定论文.pdf', '用不同姿态的平面标定板估计相机参数。');
  assert.equal(paper.kind, 'file');
  assert.equal(paper.title, '标定论文');
  assert.equal(paper.humanSummary, '用不同姿态的平面标定板估计相机参数。');
  const proj = register(s2, topic.id, 'calibration-demo', '演示工程');
  assert.equal(proj.kind, 'project');
  assert.equal(proj.entryPoint, 'README.md');
  assert.equal(cat().items.length, 2);
  assert.deepEqual(unregisteredNames(s2, topic.id), ['角点抖动.mp4']);
  assert.equal(readJson(path.join(folder, 'catalog.json')).items.length, 2);
  assert.throws(() => s2.registerItem(topic.id, { path: '标定论文.pdf', humanSummary: 'x' }), /已经登记/);

  const tree = s2.listTree(topic.id, proj.id);
  assert.deepEqual(tree.entries.map((e) => e.name), ['src', 'README.md']);
  const sub = s2.listTree(topic.id, proj.id, 'src');
  assert.deepEqual(sub.entries.map((e) => e.name), ['main.py']);
  assert.throws(() => s2.listTree(topic.id, proj.id, '../../'), /越出/);
  for (const it of cat().items) {
    assert.equal(it.aiSummary, null);
    assert.equal(s2.lib!.itemStatus.get(it.id)!.exists, true);
  }

  // 通过 App 复制一套源码：只复制，不登记
  const outside = path.join(ROOT, 'tests/.tmp/outside-demo');
  fs.rmSync(outside, { recursive: true, force: true });
  put(path.join(outside, 'README.md'), '# outside');
  put(path.join(outside, 'run.py'), 'print(2)');
  put(path.join(outside, 'node_modules', 'x', 'index.js'), 'x');
  const res = s2.addResources(topic.id, { paths: [outside] });
  assert.deepEqual(res.added, ['outside-demo']);
  assert.deepEqual(res.skippedHeavy, ['node_modules']);
  assert.equal(cat().items.length, 2);
  assert.ok(unregisteredNames(s2, topic.id).includes('outside-demo'));
  assert.ok(fs.existsSync(path.join(outside, 'README.md')));
  assert.ok(fs.existsSync(path.join(folder, 'outside-demo', 'run.py')));
  assert.ok(!fs.existsSync(path.join(folder, 'outside-demo', 'node_modules')));
  // 撤销复制：复制进来的工程被移除，来源仍在
  s2.undo();
  assert.equal(cat().items.length, 2);
  assert.ok(!fs.existsSync(path.join(folder, 'outside-demo')));
  assert.ok(fs.existsSync(path.join(outside, 'run.py')));
});

test('A06 人工摘要与备注跨重启保留；替换文件内容不算变化', () => {
  const { session, dir } = newLibrary();
  const topic = addFolderTopic(session, '张正友标定');
  const folder = folderOf(session, dir, topic.id);
  put(path.join(folder, '标定论文.pdf'), 'old-version');
  session.refresh();
  const item = register(session, topic.id, '标定论文.pdf', '用不同姿态的平面标定板估计相机参数。');
  session.updateItem(topic.id, item.id, { source: { url: 'https://doi.org/10.1109/34.888718', locator: '第 3 节' } });
  session.updateItem(topic.id, item.id, { notes: '   ' });
  session.close();

  const s2 = track(new Session());
  s2.open(dir);
  let it = s2.lib!.catalogs.get(topic.id)!.items[0];
  assert.equal(it.humanSummary, '用不同姿态的平面标定板估计相机参数。');
  assert.equal(it.notes, null);
  assert.equal(it.aiSummary, null);
  assert.equal(it.source?.locator, '第 3 节');
  assert.equal(s2.lib!.itemStatus.get(it.id)!.exists, true);
  assert.deepEqual(unregisteredNames(s2, topic.id), []);

  // 内容被替换：只认名称和类型，不提示复核，摘要保留
  put(path.join(folder, '标定论文.pdf'), 'new-version-with-different-size');
  s2.refresh();
  it = s2.lib!.catalogs.get(topic.id)!.items[0];
  assert.equal(it.humanSummary, '用不同姿态的平面标定板估计相机参数。');
  const st = s2.lib!.itemStatus.get(it.id)!;
  assert.equal(st.exists, true);
  assert.equal('changed' in st, false);
  assert.deepEqual(unregisteredNames(s2, topic.id), []);
});

test('同名冲突不覆盖：先报告，再选择保留两份；已在目录里的文件不再复制', () => {
  const { session, dir } = newLibrary();
  const topic = addFolderTopic(session, '张正友标定');
  const folder = folderOf(session, dir, topic.id);
  put(path.join(folder, '标定论文.pdf'), 'in-folder');
  session.refresh();
  const cat = () => session.lib!.catalogs.get(topic.id)!;
  assert.equal(cat().items.length, 0);

  const outside = path.join(ROOT, 'tests/.tmp/outside-' + process.pid, '标定论文.pdf');
  put(outside, 'outside');
  const r1 = session.addResources(topic.id, { paths: [outside] });
  assert.equal(r1.added.length, 0);
  assert.equal(r1.conflicts.length, 1);
  assert.equal(r1.conflicts[0].target, path.join(folder, '标定论文.pdf'));
  assert.equal(cat().items.length, 0);
  assert.equal(fs.readFileSync(path.join(folder, '标定论文.pdf'), 'utf8'), 'in-folder');

  const r2 = session.addResources(topic.id, { paths: [outside], onConflict: 'keep-both' });
  assert.deepEqual(r2.added, ['标定论文 (2).pdf']);
  assert.equal(fs.readFileSync(path.join(folder, '标定论文.pdf'), 'utf8'), 'in-folder');
  assert.equal(fs.readFileSync(path.join(folder, '标定论文 (2).pdf'), 'utf8'), 'outside');
  assert.equal(cat().items.length, 0);

  // 已在主题目录内的文件不复制、不登记，交给“未登记”
  put(path.join(folder, '新笔记.md'), 'note');
  const r3 = session.addResources(topic.id, { paths: [path.join(folder, '新笔记.md')] });
  assert.equal(r3.added.length, 0);
  assert.deepEqual(r3.skippedExisting, ['新笔记.md']);
  const r4 = session.addResources(topic.id, { paths: [path.join(folder, '新笔记.md')] });
  assert.equal(r4.added.length, 0);
  assert.deepEqual(r4.skippedExisting, ['新笔记.md']);
  assert.equal(cat().items.length, 0);

  // 清单文件不能被添加
  const r5 = session.addResources(topic.id, { paths: [path.join(folder, 'catalog.json')] });
  assert.equal(r5.added.length, 0);
  assert.equal(r5.errors.length, 1);
});

test('A12 永久删除：先预览不改动，确认后清除块和独占资料，旧撤销记录失效', async () => {
  const { session, dir } = newLibrary();
  const lib = session.lib!;
  const cal = byTitle(session, 'Calibration、线性代数与矩阵变换');
  const q = (session.addNode({ parentId: cal.id, title: '面试问题', storageType: 'text' }) as any).node;
  const z = (session.addNode({ parentId: q.id, title: '张正友标定', storageType: 'folder' }) as any).node;
  const folder = folderOf(session, dir, z.id);
  put(path.join(folder, '标定论文.pdf'), 'pdf');
  put(path.join(folder, 'calibration-demo', 'README.md'), '#');
  session.refresh();
  register(session, z.id, '标定论文.pdf');
  register(session, z.id, 'calibration-demo');
  const res = session.trash(q.id) as any;

  const preview = session.purgePreview(res.trashId);
  assert.equal(preview.blocked, false);
  assert.equal(preview.topicCount, 2);
  assert.equal(preview.folderCount, 1);
  assert.deepEqual(preview.folders, [lib.nodes.get(z.id)!.folder]);
  assert.equal(preview.items.length, 2);
  // 取消：什么都不变
  assert.ok(fs.existsSync(path.join(folder, '标定论文.pdf')));
  assert.equal(lib.trash.size, 1);

  const out = await session.purge(res.trashId);
  assert.equal(out.removedNodes, 2);
  assert.equal(lib.nodes.has(q.id), false);
  assert.equal(lib.nodes.has(z.id), false);
  assert.ok(!fs.existsSync(folder));
  assert.equal(lib.trash.size, 0);
  assert.ok(!fs.existsSync(path.join(dir, 'trash', res.trashId)));

  const u = session.undo();
  assert.equal(u.applied, false);
  assert.ok(u.skipped >= 3);
  assert.equal(lib.nodes.has(q.id), false);
});

test('A13 仍被引用的原文不会被静默清除', async () => {
  const { session, dir } = newLibrary();
  const lib = session.lib!;
  const a = addFolderTopic(session, '张正友标定');
  const b = addFolderTopic(session, '标定案例', 'FF Stereo');
  const paperPath = path.join(folderOf(session, dir, a.id), '标定论文.pdf');
  put(paperPath, 'pdf');
  session.refresh();
  const paper = register(session, a.id, '标定论文.pdf');

  session.addReference(b.id, paper.id);
  const refItem = lib.catalogs.get(b.id)!.items[0];
  assert.equal(refItem.kind, 'reference');
  assert.equal(refItem.targetResourceId, paper.id);
  assert.equal(refItem.humanSummary, null);
  const st = lib.itemStatus.get(refItem.id)!;
  assert.equal(st.exists, true);
  assert.equal(st.origin?.topicId, a.id);

  const res = session.trash(a.id) as any;
  const preview = session.purgePreview(res.trashId);
  assert.equal(preview.blocked, true);
  assert.equal(preview.references[0].refs[0].topicId, b.id);
  assert.equal(preview.references[0].refs[0].where, 'main');
  await assert.rejects(() => session.purge(res.trashId), /引用/);
  assert.ok(fs.existsSync(paperPath));
  assert.throws(() => session.removeItem(a.id, paper.id), /引用/);

  session.removeItem(b.id, refItem.id);
  assert.equal(session.purgePreview(res.trashId).blocked, false);
  await session.purge(res.trashId);
  assert.ok(!fs.existsSync(paperPath));
});

test('A14 撤销新建时保留后来加入的资料，改为移入回收站', () => {
  const { session, dir } = newLibrary();
  const lib = session.lib!;
  const cal = byTitle(session, 'Calibration、线性代数与矩阵变换');
  const topic = (session.addNode({ parentId: cal.id, title: '张正友标定', storageType: 'folder' }) as any).node;
  const folder = folderOf(session, dir, topic.id);
  put(path.join(folder, '标定论文.pdf'), 'pdf');

  const u = session.undo();
  assert.equal(u.applied, true);
  assert.equal(u.degraded, true);
  assert.match(u.message ?? '', /回收站/);
  assert.equal(lib.nodes.get(topic.id)!.placement.kind, 'trash');
  assert.equal(lib.childrenOf(cal.id).length, 0);
  assert.ok(fs.existsSync(path.join(folder, '标定论文.pdf')));
  assert.equal([...lib.trash.values()][0].branchRootId, topic.id);

  // 再撤销一次：分支回到原位
  session.undo();
  assert.equal(lib.nodes.get(topic.id)!.placement.kind, 'child');
  assert.deepEqual(titles(session, cal.id), ['张正友标定']);
});

test('文件被移走：条目保留、给出候选，重新定位后沿用 ID 和摘要', () => {
  const { session, dir } = newLibrary();
  const lib = session.lib!;
  const a = addFolderTopic(session, '张正友标定');
  const b = addFolderTopic(session, '标定案例', 'FF Stereo');
  const aFolder = folderOf(session, dir, a.id);
  const bFolder = folderOf(session, dir, b.id);
  put(path.join(aFolder, '标定论文.pdf'), 'pdf');
  session.refresh();
  const item = register(session, a.id, '标定论文.pdf', '人工摘要');

  fs.renameSync(path.join(aFolder, '标定论文.pdf'), path.join(bFolder, '标定论文.pdf'));
  session.refresh();
  assert.equal(lib.itemStatus.get(item.id)!.exists, false);
  const cands = session.candidates(a.id, item.id);
  assert.deepEqual(cands, [lib.nodes.get(b.id)!.folder + '/标定论文.pdf']);

  session.relink(a.id, item.id, cands[0]);
  const after = lib.catalogs.get(a.id)!.items[0];
  assert.equal(after.id, item.id);
  assert.equal(after.path, '标定论文.pdf');
  assert.equal(after.humanSummary, '人工摘要');
  assert.ok(fs.existsSync(path.join(aFolder, '标定论文.pdf')));
  assert.ok(fs.existsSync(path.join(bFolder, '标定论文.pdf')));
  assert.equal(lib.itemStatus.get(item.id)!.exists, true);
});

test('外部资源只登记链接；路径失效时提示重新定位', () => {
  const { session, dir } = newLibrary();
  const lib = session.lib!;
  const topic = addFolderTopic(session, '张正友标定');
  const outside = path.join(ROOT, 'tests/.tmp/outside-file.pdf');
  put(outside, 'x');
  session.addExternal(topic.id, { path: outside, title: '外部论文' });
  session.addExternal(topic.id, { path: 'https://example.com/paper', title: '网页资料' });
  assert.throws(() => session.addExternal(topic.id, { path: path.join(dir, 'map.json') }), /库内文件/);

  const items = lib.catalogs.get(topic.id)!.items.filter((i) => i.kind === 'external');
  assert.equal(items.length, 2);
  assert.equal(lib.itemStatus.get(items[0].id)!.exists, true);
  fs.rmSync(outside);
  session.refresh();
  assert.equal(lib.itemStatus.get(items[0].id)!.exists, false);
  session.updateItem(topic.id, items[0].id, { path: 'https://example.com/moved' });
  assert.equal(lib.itemStatus.get(items[0].id)!.exists, true);
  assert.equal(lib.catalogs.get(topic.id)!.items.length, 2);
});

test('移除登记后条目进入“未登记”，不会被自动登记回来', () => {
  const { session, dir } = newLibrary();
  const lib = session.lib!;
  const topic = addFolderTopic(session, '张正友标定');
  const folder = folderOf(session, dir, topic.id);
  put(path.join(folder, 'notes', 'a.md'), 'a');
  put(path.join(folder, 'demo', 'main.py'), 'print(1)');
  session.refresh();
  const cat = () => lib.catalogs.get(topic.id)!;

  const notes = register(session, topic.id, 'notes', '笔记目录');
  register(session, topic.id, 'demo', '演示工程');
  assert.equal(notes.kind, 'folder');
  session.updateItem(topic.id, notes.id, { kind: 'project', notes: '备注保留' });
  assert.equal(cat().items.find((i) => i.id === notes.id)!.kind, 'project');
  assert.equal(cat().items.find((i) => i.id === notes.id)!.notes, '备注保留');

  session.removeItem(topic.id, notes.id);
  assert.equal(cat().items.length, 1);
  assert.ok(fs.existsSync(path.join(folder, 'notes', 'a.md')));
  // 文件还在目录里：条目回到“未登记”，摘要不保留
  assert.deepEqual(unregisteredNames(session, topic.id), ['notes']);
  assert.equal(readJson(path.join(folder, 'catalog.json')).items.length, 1);

  // 反复刷新都不会把它登记回来
  session.refresh();
  session.refresh();
  assert.equal(cat().items.length, 1);
  assert.equal(cat().items.some((i) => i.path === 'notes'), false);
  assert.deepEqual(unregisteredNames(session, topic.id), ['notes']);

  // 重开应用也不会回来
  session.close();
  const s2 = track(new Session());
  s2.open(dir);
  assert.equal(s2.lib!.catalogs.get(topic.id)!.items.length, 1);
  assert.deepEqual(unregisteredNames(s2, topic.id), ['notes']);

  // 重新登记必须重新写人工摘要
  assert.throws(() => s2.registerItem(topic.id, { path: 'notes', humanSummary: '' }), /人工摘要/);
  const again = register(s2, topic.id, 'notes', '重新写的摘要');
  assert.equal(again.humanSummary, '重新写的摘要');
  assert.equal(again.notes, null);
  assert.deepEqual(unregisteredNames(s2, topic.id), []);
});

test('被知识关联当作依据的资料不能移除登记', () => {
  const { session, dir } = newLibrary();
  const lib = session.lib!;
  const a = addFolderTopic(session, '张正友标定');
  const b = addFolderTopic(session, '标定案例', 'FF Stereo');
  put(path.join(folderOf(session, dir, a.id), '标定论文.pdf'), 'pdf');
  session.refresh();
  const paper = register(session, a.id, '标定论文.pdf');

  session.addLink(b.id, { type: 'uses', targetNodeId: a.id, sourceResourceId: paper.id });
  assert.throws(() => session.removeItem(a.id, paper.id), /依据/);
  assert.equal(lib.catalogs.get(a.id)!.items.length, 1);

  session.removeLink(b.id, 0);
  session.removeItem(a.id, paper.id);
  assert.equal(lib.catalogs.get(a.id)!.items.length, 0);
  assert.deepEqual(unregisteredNames(session, a.id), ['标定论文.pdf']);
});

test('文件夹按一个对象登记：内部新增不产生未登记条目，只认名称', () => {
  const { session, dir } = newLibrary();
  const lib = session.lib!;
  const topic = addFolderTopic(session, '张正友标定');
  const folder = folderOf(session, dir, topic.id);
  put(path.join(folder, 'demo', 'main.py'), 'print(1)');
  session.refresh();
  const demo = register(session, topic.id, 'demo', '演示工程');
  assert.deepEqual(unregisteredNames(session, topic.id), []);

  // 文件夹内部新增、改名都不影响登记状态
  put(path.join(folder, 'demo', 'README.md'), '#');
  put(path.join(folder, 'demo', 'src', 'x.py'), 'x');
  session.refresh();
  assert.deepEqual(unregisteredNames(session, topic.id), []);
  assert.equal(lib.itemStatus.get(demo.id)!.exists, true);

  // 主题目录下新增顶层条目才是未登记
  put(path.join(folder, '新文件.txt'), 'x');
  session.refresh();
  assert.deepEqual(unregisteredNames(session, topic.id), ['新文件.txt']);
  assert.equal(lib.catalogs.get(topic.id)!.items.length, 1);
});
