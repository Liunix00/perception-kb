
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Session } from '../../electron/core/session';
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

test('A05 外部加入的文件重开后各登记一次；项目占一行并可展开', () => {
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
  assert.equal(cat().items.length, 3);
  const ids = cat().items.map((i) => i.id);
  s2.refresh();
  s2.refresh();
  assert.equal(cat().items.length, 3);
  assert.deepEqual(cat().items.map((i) => i.id), ids);

  const paper = cat().items.find((i) => i.path === '标定论文.pdf')!;
  assert.equal(paper.kind, 'file');
  assert.equal(paper.title, '标定论文');
  const proj = cat().items.find((i) => i.path === 'calibration-demo')!;
  assert.equal(proj.kind, 'project');
  assert.equal(proj.entryPoint, 'README.md');
  const tree = s2.listTree(topic.id, proj.id);
  assert.deepEqual(tree.entries.map((e) => e.name), ['src', 'README.md']);
  const sub = s2.listTree(topic.id, proj.id, 'src');
  assert.deepEqual(sub.entries.map((e) => e.name), ['main.py']);
  assert.throws(() => s2.listTree(topic.id, proj.id, '../../'), /越出/);
  for (const it of cat().items) {
    assert.equal(it.humanSummary, null);
    assert.equal(it.aiSummary, null);
    assert.equal(s2.lib!.itemStatus.get(it.id)!.exists, true);
  }
  assert.equal(readJson(path.join(folder, 'catalog.json')).items.length, 3);

  // 通过 App 作为项目导入一套源码
  const outside = path.join(ROOT, 'tests/.tmp/outside-demo');
  fs.rmSync(outside, { recursive: true, force: true });
  put(path.join(outside, 'README.md'), '# outside');
  put(path.join(outside, 'run.py'), 'print(2)');
  put(path.join(outside, 'node_modules', 'x', 'index.js'), 'x');
  const res = s2.addResources(topic.id, { paths: [outside], asProject: true });
  assert.equal(res.added.length, 1);
  assert.equal(res.added[0].kind, 'project');
  assert.deepEqual(res.skippedHeavy, ['node_modules']);
  assert.equal(cat().items.length, 4);
  assert.ok(fs.existsSync(path.join(outside, 'README.md')));
  assert.ok(fs.existsSync(path.join(folder, 'outside-demo', 'run.py')));
  assert.ok(!fs.existsSync(path.join(folder, 'outside-demo', 'node_modules')));
  // 撤销导入：复制进来的工程被移除，来源仍在
  s2.undo();
  assert.equal(cat().items.length, 3);
  assert.ok(!fs.existsSync(path.join(folder, 'outside-demo')));
  assert.ok(fs.existsSync(path.join(outside, 'run.py')));
});

test('A06 人工摘要与备注跨重启保留；替换新版后提示复核', () => {
  const { session, dir } = newLibrary();
  const topic = addFolderTopic(session, '张正友标定');
  const folder = folderOf(session, dir, topic.id);
  put(path.join(folder, '标定论文.pdf'), 'old-version');
  session.refresh();
  const item = session.lib!.catalogs.get(topic.id)!.items[0];
  session.updateItem(topic.id, item.id, { humanSummary: '用不同姿态的平面标定板估计相机参数。' });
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
  assert.equal(s2.lib!.itemStatus.get(it.id)!.changed, false);

  put(path.join(folder, '标定论文.pdf'), 'new-version-with-different-size');
  s2.refresh();
  it = s2.lib!.catalogs.get(topic.id)!.items[0];
  assert.equal(it.humanSummary, '用不同姿态的平面标定板估计相机参数。');
  assert.equal(s2.lib!.itemStatus.get(it.id)!.changed, true);
  s2.updateItem(topic.id, it.id, { acknowledge: true });
  assert.equal(s2.lib!.itemStatus.get(it.id)!.changed, false);
});

test('同名冲突不覆盖：先报告，再选择保留两份', () => {
  const { session, dir } = newLibrary();
  const topic = addFolderTopic(session, '张正友标定');
  const folder = folderOf(session, dir, topic.id);
  put(path.join(folder, '标定论文.pdf'), 'in-folder');
  session.refresh();
  const cat = () => session.lib!.catalogs.get(topic.id)!;

  const outside = path.join(ROOT, 'tests/.tmp/outside-' + process.pid, '标定论文.pdf');
  put(outside, 'outside');
  const r1 = session.addResources(topic.id, { paths: [outside] });
  assert.equal(r1.added.length, 0);
  assert.equal(r1.conflicts.length, 1);
  assert.equal(r1.conflicts[0].target, path.join(folder, '标定论文.pdf'));
  assert.equal(cat().items.length, 1);
  assert.equal(fs.readFileSync(path.join(folder, '标定论文.pdf'), 'utf8'), 'in-folder');

  const r2 = session.addResources(topic.id, { paths: [outside], onConflict: 'keep-both' });
  assert.equal(r2.added.length, 1);
  assert.equal(r2.added[0].path, '标定论文 (2).pdf');
  assert.equal(fs.readFileSync(path.join(folder, '标定论文.pdf'), 'utf8'), 'in-folder');
  assert.equal(fs.readFileSync(path.join(folder, '标定论文 (2).pdf'), 'utf8'), 'outside');

  // 已在主题目录内的文件只需登记；重复添加不产生第二条
  put(path.join(folder, '新笔记.md'), 'note');
  const r3 = session.addResources(topic.id, { paths: [path.join(folder, '新笔记.md')] });
  assert.equal(r3.added.length, 1);
  const r4 = session.addResources(topic.id, { paths: [path.join(folder, '新笔记.md')] });
  assert.equal(r4.added.length, 0);
  assert.equal(cat().items.length, 3);
});

test('A12 永久删除：先预览不改动，确认后清除块和独占资料，旧撤销记录失效', () => {
  const { session, dir } = newLibrary();
  const lib = session.lib!;
  const cal = byTitle(session, 'Calibration、线性代数与矩阵变换');
  const q = (session.addNode({ parentId: cal.id, title: '面试问题', storageType: 'text' }) as any).node;
  const z = (session.addNode({ parentId: q.id, title: '张正友标定', storageType: 'folder' }) as any).node;
  const folder = folderOf(session, dir, z.id);
  put(path.join(folder, '标定论文.pdf'), 'pdf');
  put(path.join(folder, 'calibration-demo', 'README.md'), '#');
  session.refresh();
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

  const out = session.purge(res.trashId);
  assert.equal(out.removedNodes, 2);
  assert.equal(lib.nodes.has(q.id), false);
  assert.equal(lib.nodes.has(z.id), false);
  assert.ok(!fs.existsSync(folder));
  assert.equal(lib.trash.size, 0);
  assert.ok(!fs.existsSync(path.join(dir, 'trash', res.trashId)));

  const u = session.undo();
  assert.equal(u.applied, false);
  assert.equal(u.skipped, 3);
  assert.equal(lib.nodes.has(q.id), false);
});

test('A13 仍被引用的原文不会被静默清除', () => {
  const { session, dir } = newLibrary();
  const lib = session.lib!;
  const a = addFolderTopic(session, '张正友标定');
  const b = addFolderTopic(session, '标定案例', 'FF Stereo');
  const paperPath = path.join(folderOf(session, dir, a.id), '标定论文.pdf');
  put(paperPath, 'pdf');
  session.refresh();
  const paper = lib.catalogs.get(a.id)!.items[0];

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
  assert.throws(() => session.purge(res.trashId), /引用/);
  assert.ok(fs.existsSync(paperPath));
  assert.throws(() => session.removeItem(a.id, paper.id), /引用/);

  session.removeItem(b.id, refItem.id);
  assert.equal(session.purgePreview(res.trashId).blocked, false);
  session.purge(res.trashId);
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
  const item = lib.catalogs.get(a.id)!.items[0];
  session.updateItem(a.id, item.id, { humanSummary: '人工摘要' });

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

test('移除登记保留文件；目录可由用户改判为项目', () => {
  const { session, dir } = newLibrary();
  const lib = session.lib!;
  const topic = addFolderTopic(session, '张正友标定');
  const folder = folderOf(session, dir, topic.id);
  put(path.join(folder, 'notes', 'a.md'), 'a');
  put(path.join(folder, 'demo', 'main.py'), 'print(1)');
  session.refresh();
  const cat = () => lib.catalogs.get(topic.id)!;
  const notes = cat().items.find((i) => i.path === 'notes')!;
  assert.equal(notes.kind, 'folder');
  session.updateItem(topic.id, notes.id, { kind: 'project', notes: '备注保留' });
  assert.equal(cat().items.find((i) => i.id === notes.id)!.kind, 'project');
  assert.equal(cat().items.find((i) => i.id === notes.id)!.notes, '备注保留');
  session.removeItem(topic.id, notes.id);
  assert.equal(cat().items.length, 1);
  assert.ok(fs.existsSync(path.join(folder, 'notes', 'a.md')));
});
