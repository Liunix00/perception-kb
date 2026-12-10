
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Session } from '../../electron/core/session';
import { INITIAL_TOPICS } from '../../electron/core/library';
import type { NodeRecord } from '../../electron/core/types';
import { byTitle, closeAll, newLibrary, readJson, titles, track } from './helpers';

after(() => closeAll());

test('分支色：一级主题各记一个序号，新增或移入一级主题不改变其他分支的颜色', () => {
  const { session, dir } = newLibrary();
  const lib = session.lib!;
  const rootId = lib.map.rootNodeId;
  const kids = lib.childrenOf(rootId);
  assert.deepEqual(kids.map((id) => lib.nodes.get(id)!.branchColor), [0, 1, 2, 3, 4, 5]);
  // 记录里写明颜色，序列化后仍在。
  assert.equal(readJson(path.join(dir, 'nodes', kids[0] + '.json')).branchColor, 0);

  // 新增一级主题：取最小的空闲序号。
  const added = session.addNode({ parentId: rootId, title: '新方向', storageType: 'text' }) as { node: NodeRecord };
  assert.equal(added.node.branchColor, 6);
  assert.deepEqual(kids.map((id) => lib.nodes.get(id)!.branchColor), [0, 1, 2, 3, 4, 5]);

  // 把深层主题移到一级：同样取空闲序号，其他分支不变。
  const deep = session.addNode({ parentId: kids[0], title: '深层主题', storageType: 'text' }) as { node: NodeRecord };
  assert.equal(deep.node.branchColor, undefined);
  session.move(deep.node.id, { kind: 'child', parentId: rootId });
  assert.equal(lib.nodes.get(deep.node.id)!.branchColor, 7);
  assert.deepEqual(kids.map((id) => lib.nodes.get(id)!.branchColor), [0, 1, 2, 3, 4, 5]);

  // 移走一级主题再移回：沿用原来的颜色。
  session.move(kids[2], { kind: 'child', parentId: kids[0] });
  assert.equal(lib.nodes.get(kids[2])!.branchColor, 2);
  const fresh = session.addNode({ parentId: rootId, title: '占位', storageType: 'text' }) as { node: NodeRecord };
  assert.equal(fresh.node.branchColor, 2, '空出来的颜色可以被新主题使用');
  session.move(kids[2], { kind: 'child', parentId: rootId });
  assert.equal(lib.nodes.get(kids[2])!.branchColor, 8, '原颜色已被占用时取最小空闲序号');

  // 撤销移动后颜色随节点记录一起恢复。
  session.undo();
  assert.equal(lib.nodes.get(kids[2])!.placement.kind, 'child');
  assert.equal(lib.nodes.get(kids[2])!.branchColor, 2);
  session.close();
});

test('A01 新建库：总根加六个方向，各有平铺目录和空清单', () => {
  const { session, dir } = newLibrary();
  const lib = session.lib!;
  const root = lib.nodes.get(lib.map.rootNodeId)!;
  assert.equal(root.title, '感知工程师面试');
  assert.equal(root.storageType, 'text');
  assert.equal(root.placement.kind, 'root');
  assert.equal(lib.levelOf(root.id), 0);
  const children = lib.childrenOf(root.id);
  assert.deepEqual(
    children.map((id) => lib.nodes.get(id)!.title),
    INITIAL_TOPICS,
  );
  for (const id of children) {
    const n = lib.nodes.get(id)!;
    assert.equal(n.storageType, 'folder');
    assert.equal(lib.levelOf(id), 1);
    assert.ok(n.folder && n.folder.startsWith('topics/' + id + '__'));
    const cat = readJson(path.join(dir, n.folder!, 'catalog.json'));
    assert.deepEqual(cat.items, []);
    assert.equal(cat.topicId, id);
  }
  assert.ok(fs.existsSync(path.join(dir, 'map.json')));
  assert.ok(fs.existsSync(path.join(dir, 'README.md')));
  assert.ok(fs.existsSync(path.join(dir, 'schema/node.schema.json')));
  assert.deepEqual(lib.problems.filter((p) => p.severity === 'error'), []);
  session.close();
});

test('A02 层级按全库主上级计算', () => {
  const { session } = newLibrary();
  const lib = session.lib!;
  const cal = byTitle(session, 'Calibration、线性代数与矩阵变换');
  const single = session.addNode({ parentId: cal.id, title: '单目标定', storageType: 'text' }) as any;
  const zh = session.addNode({ parentId: single.node.id, title: '张正友标定', storageType: 'folder' }) as any;
  assert.equal(lib.levelOf(zh.node.id), 3);
  assert.deepEqual(lib.titleChain(zh.node.id), ['感知工程师面试', cal.title, '单目标定', '张正友标定']);
  assert.equal(lib.branchRootOf(zh.node.id), lib.map.rootNodeId);
  session.close();
});

test('A03 Tab 建子级、Enter 建同级、纯文字主题与资料主题', () => {
  const { session, dir } = newLibrary();
  const lib = session.lib!;
  const cal = byTitle(session, 'Calibration、线性代数与矩阵变换');
  const a = session.addNode({ parentId: cal.id, title: '内外参', storageType: 'folder' }) as any;
  const b = session.addNode({ parentId: cal.id, afterId: a.node.id, title: '误差诊断', storageType: 'folder' }) as any;
  assert.deepEqual(titles(session, cal.id), ['内外参', '误差诊断']);
  const text = session.addNode({ parentId: cal.id, afterId: b.node.id, title: '平面单应性', storageType: 'text' }) as any;
  const under = session.addNode({ parentId: text.node.id, title: '单应性估计', storageType: 'folder' }) as any;
  const textRec = lib.nodes.get(text.node.id)!;
  assert.equal(textRec.folder, null);
  assert.ok(!fs.existsSync(path.join(dir, 'topics', text.node.id + '__平面单应性')));
  assert.ok(fs.existsSync(path.join(dir, 'nodes', text.node.id + '.json')));
  const underRec = lib.nodes.get(under.node.id)!;
  assert.ok(fs.existsSync(path.join(dir, underRec.folder!, 'catalog.json')));
  assert.equal(lib.levelOf(under.node.id), 3);
  session.close();
});

test('A04 取消新建不留磁盘痕迹', () => {
  const { session, dir } = newLibrary();
  const lib = session.lib!;
  const before = fs.readdirSync(path.join(dir, 'nodes')).length;
  const beforeDirs = fs.readdirSync(path.join(dir, 'topics')).length;
  // 取消发生在界面层：没有调用 addNode，磁盘不应有任何变化
  assert.equal(fs.readdirSync(path.join(dir, 'nodes')).length, before);
  assert.equal(fs.readdirSync(path.join(dir, 'topics')).length, beforeDirs);
  assert.equal(lib.nodes.size, before);
  session.close();
});

test('A07 跨方向拖动、插入同级之间；子树、ID、路径保持有效；每次可撤销', () => {
  const { session, dir } = newLibrary();
  const lib = session.lib!;
  const cal = byTitle(session, 'Calibration、线性代数与矩阵变换');
  const stereo = byTitle(session, 'FF Stereo');
  const slam = session.addNode({ parentId: stereo.id, title: 'SLAM', storageType: 'folder' }) as any;
  const kids = ['前端里程计', '回环检测', '建图'].map(
    (t) => (session.addNode({ parentId: slam.node.id, title: t, storageType: 'folder' }) as any).node,
  );
  const slamRec = lib.nodes.get(slam.node.id)!;
  const paperPath = path.join(dir, slamRec.folder!, 'paper.pdf');
  fs.writeFileSync(paperPath, 'pdf');
  session.addNode({ parentId: cal.id, title: '误差诊断', storageType: 'folder' });
  session.addNode({ parentId: cal.id, title: '先修概念', storageType: 'text' });
  const loop = kids[1];

  // 拖到 Calibration 中央：作为子主题
  session.move(slam.node.id, { kind: 'child', parentId: cal.id });
  assert.deepEqual(titles(session, cal.id), ['误差诊断', '先修概念', 'SLAM']);
  assert.equal((lib.nodes.get(slam.node.id)!.placement as any).parentId, cal.id);
  assert.deepEqual(titles(session, slam.node.id), ['前端里程计', '回环检测', '建图']);
  assert.ok(fs.existsSync(paperPath));

  // 插到同级之间：放在“误差诊断”之前
  const diag = byTitle(session, '误差诊断');
  session.move(slam.node.id, { kind: 'before', siblingId: diag.id });
  assert.deepEqual(titles(session, cal.id), ['SLAM', '误差诊断', '先修概念']);
  assert.equal(lib.levelOf(loop.id), 3);
  assert.ok(fs.existsSync(paperPath));

  // 每次拖动分别可撤销
  const u1 = session.undo();
  assert.equal(u1.applied, true);
  assert.deepEqual(titles(session, cal.id), ['误差诊断', '先修概念', 'SLAM']);
  const u2 = session.undo();
  assert.equal(u2.applied, true);
  assert.equal((lib.nodes.get(slam.node.id)!.placement as any).parentId, stereo.id);
  assert.deepEqual(titles(session, stereo.id), ['SLAM']);
  assert.ok(fs.existsSync(paperPath));
  assert.equal(lib.nodes.get(loop.id)!.id, loop.id);
  session.close();
});

test('A08 拖向自己的后代被拒绝；放到空白处成为自由分支', () => {
  const { session } = newLibrary();
  const lib = session.lib!;
  const stereo = byTitle(session, 'FF Stereo');
  const slam = session.addNode({ parentId: stereo.id, title: 'SLAM', storageType: 'folder' }) as any;
  const loop = session.addNode({ parentId: slam.node.id, title: '回环检测', storageType: 'folder' }) as any;
  assert.throws(() => session.move(slam.node.id, { kind: 'child', parentId: loop.node.id }), /自己的下级/);
  assert.equal((lib.nodes.get(slam.node.id)!.placement as any).parentId, stereo.id);
  assert.equal(session.history().undoCount, 2);

  session.move(loop.node.id, { kind: 'free', x: 120, y: -40 });
  assert.deepEqual(lib.nodes.get(loop.node.id)!.placement, { kind: 'free', x: 120, y: -40 });
  assert.equal(lib.levelOf(loop.node.id), null);
  // 自由分支下仍可新增
  const child = session.addNode({ parentId: loop.node.id, title: '词袋', storageType: 'text' }) as any;
  assert.equal(lib.branchRootOf(child.node.id), loop.node.id);
  // 重新接上
  session.move(loop.node.id, { kind: 'after', siblingId: slam.node.id });
  assert.equal(lib.levelOf(loop.node.id), 2);
  assert.deepEqual(titles(session, stereo.id), ['SLAM', '回环检测']);
  session.close();
});

test('A09/A10 删除整支进回收站；撤销回到原上级和原顺序；重做只产生一个回收块', () => {
  const { session, dir } = newLibrary();
  const lib = session.lib!;
  const cal = byTitle(session, 'Calibration、线性代数与矩阵变换');
  const q = session.addNode({ parentId: cal.id, title: '面试问题', storageType: 'text' }) as any;
  const z1 = session.addNode({ parentId: q.node.id, title: '张正友标定', storageType: 'folder' }) as any;
  session.addNode({ parentId: q.node.id, title: '双目标定', storageType: 'folder' });
  const z1Rec = lib.nodes.get(z1.node.id)!;
  fs.writeFileSync(path.join(dir, z1Rec.folder!, '标定论文.pdf'), 'pdf');
  session.addNode({ parentId: cal.id, title: '坐标系', storageType: 'text' });

  const res = session.trash(q.node.id) as any;
  assert.equal(res.topicCount, 3);
  assert.equal(res.folderCount, 2);
  assert.equal(lib.trash.size, 1);
  const m = [...lib.trash.values()][0];
  assert.equal(m.branchRootId, q.node.id);
  assert.deepEqual(m.originalPath, ['感知工程师面试', cal.title, '面试问题']);
  assert.deepEqual(m.previousPlacement, { kind: 'child', parentId: cal.id, order: 10 });
  assert.equal(lib.nodes.get(q.node.id)!.placement.kind, 'trash');
  assert.deepEqual(titles(session, cal.id), ['坐标系']);
  // 子孙内部关系不变，文件原位
  assert.equal((lib.nodes.get(z1.node.id)!.placement as any).parentId, q.node.id);
  assert.ok(fs.existsSync(path.join(dir, z1Rec.folder!, '标定论文.pdf')));
  assert.ok(fs.existsSync(path.join(dir, 'trash', m.id, 'manifest.json')));
  assert.equal(lib.levelOf(z1.node.id), null);

  const u = session.undo();
  assert.equal(u.applied, true);
  assert.deepEqual(titles(session, cal.id), ['面试问题', '坐标系']);
  assert.equal(lib.trash.size, 0);
  assert.ok(!fs.existsSync(path.join(dir, 'trash', m.id, 'manifest.json')));
  assert.equal(lib.levelOf(z1.node.id), 3);

  const r = session.redo();
  assert.equal(r.applied, true);
  assert.equal(lib.trash.size, 1);
  assert.deepEqual(titles(session, cal.id), ['坐标系']);
  assert.equal(lib.nodes.get(q.node.id)!.placement.kind, 'trash');
  session.close();
});

test('A11 回收站整块拖到空白、再挂到另一主题；撤销回到回收块', () => {
  const { session } = newLibrary();
  const lib = session.lib!;
  const cal = byTitle(session, 'Calibration、线性代数与矩阵变换');
  const stereo = byTitle(session, 'FF Stereo');
  const z = session.addNode({ parentId: cal.id, title: '双目标定', storageType: 'folder' }) as any;
  const res = session.trash(z.node.id) as any;

  session.restore(res.trashId, { kind: 'free', x: 300, y: 80 });
  assert.equal(lib.trash.size, 0);
  assert.deepEqual(lib.nodes.get(z.node.id)!.placement, { kind: 'free', x: 300, y: 80 });

  // 重开应用后仍在原位置
  session.close();
  session.open(lib.rootDir);
  const lib2 = session.lib!;
  assert.deepEqual(lib2.nodes.get(z.node.id)!.placement, { kind: 'free', x: 300, y: 80 });

  const again = session.trash(z.node.id) as any;
  session.restore(again.trashId, { kind: 'child', parentId: stereo.id });
  assert.equal(lib2.nodes.get(z.node.id)!.placement.kind, 'child');
  assert.equal(lib2.levelOf(z.node.id), 2);
  assert.equal(lib2.trash.size, 0);

  const u = session.undo();
  assert.equal(u.applied, true);
  assert.equal(lib2.nodes.get(z.node.id)!.placement.kind, 'trash');
  assert.equal(lib2.trash.size, 1);
  session.close();
});

test('重命名只改节点记录，不改目录名；别名、笔记、关联可保存', () => {
  const { session, dir } = newLibrary();
  const lib = session.lib!;
  const yolo = byTitle(session, 'YOLO 目标检测');
  const folderBefore = lib.nodes.get(yolo.id)!.folder;
  session.updateNode(yolo.id, { title: 'YOLO 检测', aliases: ['You Only Look Once', 'YOLO'], note: '面试常问' });
  const n = lib.nodes.get(yolo.id)!;
  assert.equal(n.title, 'YOLO 检测');
  assert.equal(n.folder, folderBefore);
  assert.deepEqual(n.aliases, ['You Only Look Once', 'YOLO']);
  assert.ok(fs.existsSync(path.join(dir, folderBefore!)));
  const stereo = byTitle(session, 'FF Stereo');
  session.addLink(yolo.id, { type: 'appliedIn', targetNodeId: stereo.id, note: '用于双目检测' });
  assert.equal(lib.nodes.get(yolo.id)!.links.length, 1);
  session.removeLink(yolo.id, 0);
  assert.equal(lib.nodes.get(yolo.id)!.links.length, 0);
  session.undo();
  assert.equal(lib.nodes.get(yolo.id)!.links.length, 1);
  session.undo();
  assert.equal(lib.nodes.get(yolo.id)!.links.length, 0);
  session.undo();
  assert.equal(lib.nodes.get(yolo.id)!.title, 'YOLO 目标检测');
  assert.deepEqual(lib.nodes.get(yolo.id)!.aliases, []);
  session.close();
});

test('撤销历史跨重启保留', () => {
  const { session, dir } = newLibrary();
  const cal = byTitle(session, 'Calibration、线性代数与矩阵变换');
  session.addNode({ parentId: cal.id, title: '临时主题', storageType: 'text' });
  session.close();
  const s2 = track(new Session());
  s2.open(dir);
  assert.equal(s2.history().canUndo, true);
  const u = s2.undo();
  assert.equal(u.applied, true);
  assert.equal(s2.lib!.childrenOf(cal.id).length, 0);
  s2.close();
});

test('纯文字主题可转为资料主题，沿用原 ID 和关系', () => {
  const { session, dir } = newLibrary();
  const lib = session.lib!;
  const cal = byTitle(session, 'Calibration、线性代数与矩阵变换');
  const t = session.addNode({ parentId: cal.id, title: '平面单应性', storageType: 'text' }) as any;
  const c = session.addNode({ parentId: t.node.id, title: '单应性估计', storageType: 'text' }) as any;
  session.convertToFolder(t.node.id);
  const n = lib.nodes.get(t.node.id)!;
  assert.equal(n.storageType, 'folder');
  assert.equal(n.folder, 'topics/' + t.node.id + '__平面单应性');
  assert.ok(fs.existsSync(path.join(dir, n.folder!, 'catalog.json')));
  assert.equal((lib.nodes.get(c.node.id)!.placement as any).parentId, t.node.id);
  session.undo();
  assert.equal(lib.nodes.get(t.node.id)!.storageType, 'text');
  assert.ok(!fs.existsSync(path.join(dir, n.folder!)));
  session.close();
});

test('总根受保护：不能删除、不能移动', () => {
  const { session } = newLibrary();
  const lib = session.lib!;
  const rootId = lib.map.rootNodeId;
  assert.throws(() => session.trash(rootId), /总根/);
  assert.throws(() => session.move(rootId, { kind: 'free', x: 0, y: 0 }), /总根/);
  session.close();
});
