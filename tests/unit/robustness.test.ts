
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Session } from '../../electron/core/session';
import { byTitle, closeAll, newLibrary, put, readJson, tmpDir, track } from './helpers';

after(() => closeAll());

function git(args: string[], cwd: string): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

function folderOf(session: Session, dir: string, id: string): string {
  const f = session.lib!.nodes.get(id)?.folder;
  if (!f) throw new Error('主题没有目录：' + id);
  return path.join(dir, f);
}

function addFolderTopic(session: Session, title: string, parentTitle = 'Calibration、线性代数与矩阵变换'): { id: string; title: string } {
  const parent = byTitle(session, parentTitle);
  return (session.addNode({ parentId: parent.id, title, storageType: 'folder' }) as any).node;
}

/** 写完人工摘要后确认登记。 */
function register(session: Session, topicId: string, name: string, summary = '人工摘要'): void {
  session.registerItem(topicId, { path: name, humanSummary: summary });
}

function unregisteredNames(session: Session, topicId: string): string[] {
  return (session.lib!.unregistered.get(topicId) ?? []).map((e) => e.path).sort();
}

async function waitFor(cond: () => boolean, timeoutMs: number): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (cond()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return cond();
}

test('A15 保存中断：重开后补完', () => {
  const { session, dir } = newLibrary();
  const topic = addFolderTopic(session, '张正友标定');
  session.crashMode = true;
  session.faultAfterWrites = 1;
  assert.throws(() => session.addNode({ parentId: topic.id, title: '标定板', storageType: 'folder' }), /模拟断电/);
  session.close();

  const s2 = track(new Session());
  s2.open(dir);
  assert.match(s2.recoveryNote ?? '', /补完/);
  const child = byTitle(s2, '标定板');
  assert.equal(s2.lib!.nodes.get(child.id)!.storageType, 'folder');
  assert.ok(fs.existsSync(path.join(dir, s2.lib!.nodes.get(child.id)!.folder!, 'catalog.json')));
  assert.equal(s2.history().canUndo, true);
  assert.equal(s2.history().undoLabel, '新建主题「标定板」');
  assert.deepEqual(s2.lib!.problems.filter((p) => p.severity === 'error'), []);
});

test('A15 保存中断后文件被外部改动：重开时回退', () => {
  const { session, dir } = newLibrary();
  const topic = addFolderTopic(session, '张正友标定');
  const before = new Set(fs.readdirSync(path.join(dir, 'nodes')));
  session.crashMode = true;
  session.faultAfterWrites = 1;
  assert.throws(() => session.addNode({ parentId: topic.id, title: '标定板', storageType: 'folder' }), /模拟断电/);
  const created = fs.readdirSync(path.join(dir, 'nodes')).filter((f) => !before.has(f));
  assert.equal(created.length, 1);
  const id = created[0].replace(/\.json$/, '');
  // 外部把刚写入的节点文件改成了别的内容
  fs.writeFileSync(path.join(dir, 'nodes', created[0]), '{"id":"' + id + '","title":"被外部改写"}\n');
  session.close();

  const s2 = track(new Session());
  s2.open(dir);
  assert.match(s2.recoveryNote ?? '', /回退/);
  assert.equal(s2.lib!.nodes.has(id), false);
  // 外部改过的文件不被覆盖，留给用户处理
  assert.equal(fs.existsSync(path.join(dir, 'nodes', created[0])), true);
  assert.ok(s2.lib!.problems.some((p) => p.code === 'schema-invalid'));
  assert.equal(fs.existsSync(path.join(dir, 'topics', id + '__标定板')), false);
  // 中断的那笔操作没有进入撤销历史；此前成功的操作仍可撤销
  assert.equal(s2.history().undoCount, 1);
  assert.equal(s2.history().undoLabel, '新建主题「张正友标定」');
});

test('A15 主题目录被外部改名：按 ID 重新定位', () => {
  const { session, dir } = newLibrary();
  const topic = addFolderTopic(session, '张正友标定');
  const folder = folderOf(session, dir, topic.id);
  put(path.join(folder, '标定论文.pdf'), 'pdf');
  session.refresh();
  register(session, topic.id, '标定论文.pdf');
  session.close();
  fs.renameSync(folder, path.join(dir, 'topics', topic.id + '__Zhang'));

  const s2 = track(new Session());
  s2.open(dir);
  assert.equal(s2.lib!.nodes.get(topic.id)!.folder, 'topics/' + topic.id + '__Zhang');
  assert.equal(s2.lib!.catalogs.get(topic.id)!.items.length, 1);
  assert.ok(s2.lib!.problems.some((p) => p.code === 'folder-relocated'));
  assert.deepEqual(s2.lib!.problems.filter((p) => p.severity === 'error'), []);
});

test('A15 两个目录带相同 ID：列出候选，人工选择', () => {
  const { session, dir } = newLibrary();
  const topic = addFolderTopic(session, '张正友标定');
  const folder = folderOf(session, dir, topic.id);
  put(path.join(folder, '标定论文.pdf'), 'pdf');
  session.refresh();
  session.close();
  const dirA = path.join(dir, 'topics', topic.id + '__A');
  const dirB = path.join(dir, 'topics', topic.id + '__B');
  fs.renameSync(folder, dirA);
  put(path.join(dirB, '另一份.pdf'), 'other');

  const s2 = track(new Session());
  s2.open(dir);
  const problem = s2.lib!.problems.find((p) => p.code === 'folder-ambiguous');
  assert.ok(problem);
  assert.deepEqual(problem!.candidates?.map((c) => c.path).sort(), ['topics/' + topic.id + '__A', 'topics/' + topic.id + '__B']);
  assert.throws(() => s2.updateNode(topic.id, { note: 'x' }), /暂停写入/);

  s2.resolveFolder(topic.id, 'topics/' + topic.id + '__B');
  assert.equal(s2.lib!.nodes.get(topic.id)!.folder, 'topics/' + topic.id + '__B');
  assert.equal(s2.lib!.blocked.has(topic.id), false);
  // 新目录里没有清单：条目为空，目录里的文件只算“未登记”
  assert.deepEqual(s2.lib!.catalogs.get(topic.id)!.items, []);
  assert.deepEqual(unregisteredNames(s2, topic.id), ['另一份.pdf']);
  s2.updateNode(topic.id, { note: 'x' });
  assert.equal(s2.lib!.nodes.get(topic.id)!.note, 'x');
});

test('A15 目录整个丢失：提示重新定位，可重建空目录', () => {
  const { session, dir } = newLibrary();
  const topic = addFolderTopic(session, '张正友标定');
  const folder = folderOf(session, dir, topic.id);
  put(path.join(folder, '标定论文.pdf'), 'pdf');
  session.refresh();
  session.close();
  fs.rmSync(folder, { recursive: true, force: true });

  const s2 = track(new Session());
  s2.open(dir);
  assert.ok(s2.lib!.problems.some((p) => p.code === 'folder-missing'));
  // 目录连同清单一起丢失：条目无从读取，等待重新定位
  assert.deepEqual(s2.lib!.catalogs.get(topic.id)!.items, []);
  s2.createMissingFolder(topic.id);
  assert.ok(!s2.lib!.problems.some((p) => p.code === 'folder-missing'));
  assert.deepEqual(s2.lib!.catalogs.get(topic.id)!.items, []);
  assert.ok(fs.existsSync(path.join(folder, 'catalog.json')));
});

test('结构错误：成环、重复 ID、无法解析的文件都会被指出并阻止相关写入', () => {
  const { session, dir } = newLibrary();
  const cal = byTitle(session, 'Calibration、线性代数与矩阵变换');
  const a = (session.addNode({ parentId: cal.id, title: 'A', storageType: 'text' }) as any).node;
  const b = (session.addNode({ parentId: a.id, title: 'B', storageType: 'text' }) as any).node;
  session.close();

  const aFile = path.join(dir, 'nodes', a.id + '.json');
  const aRec = readJson(aFile);
  aRec.placement.parentId = b.id;
  fs.writeFileSync(aFile, JSON.stringify(aRec, null, 2) + '\n');
  fs.copyFileSync(path.join(dir, 'nodes', cal.id + '.json'), path.join(dir, 'nodes', 'dup.json'));
  put(path.join(dir, 'nodes', 'broken.json'), '{ not json');

  const s2 = track(new Session());
  s2.open(dir);
  const codes = s2.lib!.problems.map((p) => p.code);
  assert.ok(codes.includes('cycle'));
  assert.ok(codes.includes('duplicate-id'));
  assert.ok(codes.includes('json-parse'));
  assert.throws(() => s2.updateNode(a.id, { note: 'x' }), /暂停写入/);
  assert.throws(() => s2.updateNode(cal.id, { note: 'x' }), /暂停写入/);
  // 其他分支仍可编辑
  const yolo = byTitle(s2, 'YOLO 目标检测');
  s2.updateNode(yolo.id, { note: 'ok' });
  assert.equal(s2.lib!.nodes.get(yolo.id)!.note, 'ok');
});

test('关联目标不存在时给出警告，并可移除', () => {
  const { session, dir } = newLibrary();
  const cal = byTitle(session, 'Calibration、线性代数与矩阵变换');
  session.close();
  const calFile = path.join(dir, 'nodes', cal.id + '.json');
  const rec = readJson(calFile);
  rec.links = [{ type: 'uses', targetNodeId: 'n-missing' }];
  fs.writeFileSync(calFile, JSON.stringify(rec, null, 2) + '\n');

  const s2 = track(new Session());
  s2.open(dir);
  assert.ok(s2.lib!.problems.some((p) => p.code === 'broken-link'));
  s2.removeLink(cal.id, 0);
  assert.ok(!s2.lib!.problems.some((p) => p.code === 'broken-link'));
});

test('A16 Git 交接：甲回收并推送，乙拉取后取回并只撤销自己的拖动', () => {
  const bare = tmpDir('bare');
  fs.mkdirSync(bare, { recursive: true });
  git(['init', '--bare', '-b', 'main'], bare);
  const { session, dir } = newLibrary();
  const stereo = byTitle(session, 'FF Stereo');
  const z = addFolderTopic(session, '双目标定');
  const paperPath = path.join(folderOf(session, dir, z.id), '标定论文.pdf');
  put(paperPath, 'pdf');
  session.refresh();
  register(session, z.id, '标定论文.pdf');
  session.trash(z.id);
  session.close();
  git(['init', '-b', 'main'], dir);
  git(['add', '-A'], dir);
  git(['-c', 'user.name=甲', '-c', 'user.email=a@example.com', 'commit', '-m', '回收双目标定'], dir);
  git(['remote', 'add', 'origin', bare], dir);
  git(['push', '-u', 'origin', 'main'], dir);

  const bDir = tmpDir('clone');
  git(['clone', bare, bDir], bare);
  const s2 = track(new Session());
  s2.open(bDir);
  const lib2 = s2.lib!;
  assert.equal(lib2.trash.size, 1);
  const m = [...lib2.trash.values()][0];
  const paper = lib2.catalogs.get(z.id)!.items[0];
  assert.equal(lib2.itemStatus.get(paper.id)!.exists, true);
  assert.equal(s2.history().canUndo, false);

  s2.restore(m.id, { kind: 'child', parentId: stereo.id });
  assert.equal((lib2.nodes.get(z.id)!.placement as any).parentId, stereo.id);
  assert.equal(lib2.levelOf(z.id), 2);
  assert.equal(s2.history().undoCount, 1);

  const u = s2.undo();
  assert.equal(u.applied, true);
  assert.equal(lib2.nodes.get(z.id)!.placement.kind, 'trash');
  assert.equal(lib2.trash.size, 1);
  assert.equal(lib2.itemStatus.get(paper.id)!.exists, true);
  assert.equal(s2.history().canUndo, false);
});

test('A18 整库复制到别处后仍可读取；缺失的外部依赖有提示', () => {
  const { session, dir } = newLibrary();
  const lib = session.lib!;
  const topic = addFolderTopic(session, '张正友标定');
  put(path.join(folderOf(session, dir, topic.id), '标定论文.pdf'), 'pdf');
  session.refresh();
  const res = session.registerItem(topic.id, { path: '标定论文.pdf', humanSummary: '人工摘要' }) as { itemId: string };
  const item = lib.catalogs.get(topic.id)!.items.find((i) => i.id === res.itemId)!;
  session.updateItem(topic.id, item.id, { notes: '备注' });
  const gone = path.join(dir, '..', 'outside-' + process.pid + '.pdf');
  put(gone, 'x');
  session.addExternal(topic.id, { path: gone, title: '库外论文' });
  const other = addFolderTopic(session, '临时主题', 'FF Stereo');
  session.trash(other.id);
  const nodeCount = lib.nodes.size;
  const trashCount = lib.trash.size;
  session.close();

  const copy = tmpDir('copy');
  fs.cpSync(dir, copy, { recursive: true });
  fs.rmSync(gone);
  const s2 = track(new Session());
  s2.open(copy);
  const lib2 = s2.lib!;
  assert.equal(lib2.nodes.size, nodeCount);
  assert.equal(lib2.trash.size, trashCount);
  assert.equal(lib2.catalogs.get(topic.id)!.items[0].humanSummary, '人工摘要');
  assert.equal(lib2.itemStatus.get(item.id)!.exists, true);
  const ext = lib2.catalogs.get(topic.id)!.items.find((i) => i.kind === 'external')!;
  assert.equal(lib2.itemStatus.get(ext.id)!.exists, false);
  assert.equal(lib2.nodes.get(other.id)!.placement.kind, 'trash');
  assert.deepEqual(lib2.problems.filter((p) => p.severity === 'error'), []);
});

test('库打开期间监测外部新增文件：出现在“未登记”，不自动登记', async () => {
  const { session, dir } = newLibrary();
  const topic = addFolderTopic(session, '张正友标定');
  const folder = folderOf(session, dir, topic.id);
  put(path.join(folder, '新论文.pdf'), 'pdf');
  const ok = await waitFor(() => unregisteredNames(session, topic.id).includes('新论文.pdf'), 10000);
  assert.equal(ok, true);
  assert.equal(session.lib!.catalogs.get(topic.id)!.items.length, 0);
  assert.equal(readJson(path.join(folder, 'catalog.json')).items.length, 0);
});
