
// 界面层的纯函数：整库索引（model）与导图布局、落点判定（layout）。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ancestorsOf, buildIndex, chainOf, defaultCollapsed, isWithin, searchLibrary, subtreeOf } from '../../src/model';
import { DRAFT_ID, computeLayout, findFreeSpot, hitTest, layoutDetached, rectsOverlap, wrapText } from '../../src/layout';
import type { CatalogDoc, NodeRecord, Placement, Snapshot } from '../../src/types';

function node(id: string, title: string, placement: Placement, storageType: 'folder' | 'text' = 'text', aliases: string[] = []): NodeRecord {
  return { id, title, aliases, storageType, kind: '', placement, folder: storageType === 'folder' ? 'topics/' + id + '__' + title : null, note: '', links: [] };
}

function child(id: string, title: string, parentId: string, order: number, storageType: 'folder' | 'text' = 'text', aliases: string[] = []): NodeRecord {
  return node(id, title, { kind: 'child', parentId, order }, storageType, aliases);
}

function snapshotOf(nodes: NodeRecord[], extra: Partial<Snapshot> = {}): Snapshot {
  return {
    rootDir: '/tmp/lib',
    libraryId: 'lib-test',
    rootNodeId: 'root',
    nodes,
    catalogs: {},
    unregistered: {},
    trash: [],
    itemStatus: {},
    problems: [],
    history: { canUndo: false, canRedo: false, undoLabel: null, redoLabel: null, undoCount: 0, redoCount: 0 },
    revision: 'r1',
    readOnly: false,
    ...extra,
  };
}

/**
 * root
 * ├─ a Calibration
 * │  ├─ a1 单目标定
 * │  │  └─ a1x 张正友标定
 * │  └─ a2 误差诊断
 * │     ├─ a2x 重投影误差
 * │     └─ a2y 角点抖动
 * ├─ b FF Stereo  ├─ c YOLO  ├─ d FoundationPose  ├─ e ROS  ├─ f Camera
 * fr 自由分支        tr 已回收分支 → tr1 回收子主题
 */
function tree(): NodeRecord[] {
  return [
    node('root', '感知工程师面试', { kind: 'root' }),
    child('a', 'Calibration', 'root', 10, 'folder'),
    child('a1', '单目标定', 'a', 20, 'folder'),
    child('a1x', '张正友标定', 'a1', 30, 'folder', ['Zhang calibration', '平面标定法']),
    child('a2', '误差诊断', 'a', 40),
    child('a2x', '重投影误差', 'a2', 50),
    child('a2y', '角点抖动', 'a2', 60),
    child('b', 'FF Stereo', 'root', 70, 'folder'),
    child('c', 'YOLO', 'root', 80, 'folder'),
    child('d', 'FoundationPose', 'root', 90, 'folder'),
    child('e', 'ROS', 'root', 100, 'folder'),
    child('f', 'Camera', 'root', 110, 'folder'),
    node('fr', '自由分支', { kind: 'free', x: 400, y: -300 }, 'folder'),
    node('tr', '已回收分支', { kind: 'trash', trashId: 'd1' }, 'folder'),
    child('tr1', '回收子主题', 'tr', 10),
  ];
}

const A_SUBTREE = ['a', 'a1', 'a1x', 'a2', 'a2x', 'a2y'];

test('索引：层级按全库主上级计算，总根 0、一级主题 1、张正友标定 3', () => {
  const index = buildIndex(snapshotOf(tree()));
  assert.equal(index.level.get('root'), 0);
  for (const id of ['a', 'b', 'c', 'd', 'e', 'f']) assert.equal(index.level.get(id), 1);
  assert.equal(index.level.get('a1'), 2);
  assert.equal(index.level.get('a2'), 2);
  assert.equal(index.level.get('a1x'), 3);
  // 自由分支与回收站里的节点没有全库层级。
  assert.equal(index.level.has('fr'), false);
  assert.equal(index.level.has('tr'), false);
  assert.equal(index.level.has('tr1'), false);
  // 聚焦与否不改变层级：层级只由主上级链决定。
  assert.deepEqual(index.branch.get('a1x'), { kind: 'root' });
  assert.deepEqual(index.branch.get('fr'), { kind: 'free' });
  assert.deepEqual(index.branch.get('tr1'), { kind: 'trash', trashId: 'd1' });
});

test('索引：同级顺序、上下级与子树', () => {
  const index = buildIndex(snapshotOf(tree()));
  assert.deepEqual(index.children.get('root'), ['a', 'b', 'c', 'd', 'e', 'f']);
  assert.deepEqual(index.children.get('a'), ['a1', 'a2']);
  assert.equal(index.parent.get('a1x'), 'a1');
  assert.deepEqual(chainOf(index, 'a1x'), ['root', 'a', 'a1', 'a1x']);
  assert.deepEqual(ancestorsOf(index, 'a1x'), ['a1', 'a', 'root']);
  assert.equal(isWithin(index, 'a1x', 'a'), true);
  assert.equal(isWithin(index, 'a', 'a1x'), false);
  assert.deepEqual([...subtreeOf(index, 'a')].sort(), ['a1', 'a1x', 'a2', 'a2x', 'a2y']);
  assert.equal(index.descendants.get('a'), 5);
  assert.deepEqual(index.freeRoots, ['fr']);
  // 没有记录颜色时按一级主题的 ID 顺序分配。
  assert.equal(index.colorIndex.get('a'), 0);
  assert.equal(index.colorIndex.get('f'), 5);
  assert.equal(index.colorIndex.get('a1x'), 0);
  assert.equal(index.colorIndex.get('fr'), -1);
});

test('索引：分支色以记录为准，冲突或缺省时按 ID 顺序补位', () => {
  const nodes = tree();
  const color = (id: string, branchColor?: number): void => {
    const n = nodes.find((x) => x.id === id);
    if (n) n.branchColor = branchColor;
  };
  color('a', 3);
  color('b', 1);
  color('c', 1); // 与 b 冲突
  color('d', 9);
  const index = buildIndex(snapshotOf(nodes));
  // ID 顺序 a b c d e f：a=3、b=1、c 冲突取最小空闲 0、d=9、e=2、f=4。
  assert.equal(index.colorIndex.get('a'), 3);
  assert.equal(index.colorIndex.get('b'), 1);
  assert.equal(index.colorIndex.get('c'), 0);
  assert.equal(index.colorIndex.get('d'), 9);
  assert.equal(index.colorIndex.get('e'), 2);
  assert.equal(index.colorIndex.get('f'), 4);
  // 后代沿用所属一级主题的颜色。
  assert.equal(index.colorIndex.get('a1x'), 3);
  assert.equal(index.colorIndex.get('a2y'), 3);
});

test('索引：成环或上级缺失的节点不会让构建失败', () => {
  const nodes = tree();
  nodes.push(child('x', '环一', 'y', 10), child('y', '环二', 'x', 10), child('z', '孤儿', '不存在', 10));
  const index = buildIndex(snapshotOf(nodes));
  assert.equal(index.parent.has('z'), false);
  assert.equal(index.level.has('x'), false);
  assert.deepEqual(chainOf(index, 'x').length <= 2, true);
});

test('索引：默认折叠只收起视图深度 ≥ 2 且有下级的主题', () => {
  const index = buildIndex(snapshotOf(tree()));
  assert.deepEqual(defaultCollapsed(index, 'root'), ['a1', 'a2']);
  assert.deepEqual(defaultCollapsed(index, 'a'), []);
  assert.deepEqual(defaultCollapsed(index, 'a1'), []);
});

test('索引：资料计数区分待写摘要、需处理与未登记', () => {
  const catalogs: Record<string, CatalogDoc> = {
    a1x: {
      formatVersion: 1,
      topicId: 'a1x',
      items: [
        { id: 'r1', kind: 'file', title: '标定论文', path: '标定论文.pdf', humanSummary: '已写', aiSummary: null, notes: null },
        { id: 'r2', kind: 'project', title: '演示工程', path: 'demo', humanSummary: '   ', aiSummary: null, notes: null },
      ],
    },
    b: { formatVersion: 1, topicId: 'b', items: [] },
  };
  const unregistered = {
    a1x: [
      { path: '新论文.pdf', kind: 'file' as const, title: '新论文', isDirectory: false, resolvedPath: '/tmp/lib/topics/a1x__张正友标定/新论文.pdf' },
      { path: 'demo2', kind: 'folder' as const, title: 'demo2', isDirectory: true, resolvedPath: '/tmp/lib/topics/a1x__张正友标定/demo2' },
    ],
  };
  const index = buildIndex(snapshotOf(tree(), { catalogs, itemStatus: { r2: { exists: false } }, unregistered }));
  assert.deepEqual(index.topicItems.get('a1x'), { total: 2, missingSummary: 1, issues: 1, unregistered: 2 });
  assert.equal(index.itemOwner.get('r1'), 'a1x');
  // 没有未登记条目的主题计数为 0
  assert.deepEqual(index.topicItems.get('b'), { total: 0, missingSummary: 0, issues: 0, unregistered: 0 });
});

test('搜索：中英文名称、别名与资料名；默认不含回收站', () => {
  const catalogs: Record<string, CatalogDoc> = {
    a1x: {
      formatVersion: 1,
      topicId: 'a1x',
      items: [{ id: 'r1', kind: 'file', title: '标定论文', path: '标定论文.pdf', humanSummary: '平面标定板姿态', aiSummary: null, notes: '面试追问' }],
    },
  };
  const index = buildIndex(snapshotOf(tree(), { catalogs }));
  const alias = searchLibrary(index, 'zhang', false);
  assert.equal(alias.length, 1);
  assert.equal(alias[0].nodeId, 'a1x');
  assert.equal(alias[0].detail, '别名：Zhang calibration');
  assert.deepEqual(alias[0].path, ['感知工程师面试', 'Calibration', '单目标定', '张正友标定']);

  const byItem = searchLibrary(index, '标定论文', false);
  assert.ok(byItem.some((h) => h.kind === 'item' && h.itemId === 'r1' && h.nodeId === 'a1x'));
  assert.ok(searchLibrary(index, '平面标定板', false).some((h) => h.itemId === 'r1'));
  assert.ok(searchLibrary(index, '追问', false).some((h) => h.itemId === 'r1'));

  assert.deepEqual(searchLibrary(index, '回收', false), []);
  const withTrash = searchLibrary(index, '回收', true);
  assert.equal(withTrash.length, 2);
  assert.ok(withTrash.every((h) => h.inTrash));
  assert.deepEqual(searchLibrary(index, '   ', true), []);
});

test('布局：焦点居中、左右分布、互不重叠，总览不含自由分支与回收站', () => {
  const index = buildIndex(snapshotOf(tree()));
  const layout = computeLayout(index, { focusId: 'root', collapsed: [] });
  const focus = layout.byId.get('root');
  assert.ok(focus);
  assert.equal(focus.depth, 0);
  assert.ok(Math.abs(focus.box.x + focus.box.w / 2) < 0.01);
  assert.ok(Math.abs(focus.box.y + focus.box.h / 2) < 0.01);
  assert.equal(layout.stub, null);

  const first = layout.nodes.filter((n) => n.depth === 1);
  assert.deepEqual([...new Set(first.map((n) => n.side))].sort(), ['left', 'right']);
  assert.equal(layout.byId.has('fr'), false);
  assert.equal(layout.byId.has('tr'), false);
  assert.equal(layout.byId.has('tr1'), false);

  for (let i = 0; i < layout.nodes.length; i += 1) {
    const p = layout.nodes[i];
    assert.ok(p.box.x >= layout.bounds.x - 0.01 && p.box.y >= layout.bounds.y - 0.01);
    assert.ok(p.box.x + p.box.w <= layout.bounds.x + layout.bounds.w + 0.01);
    assert.ok(p.box.y + p.box.h <= layout.bounds.y + layout.bounds.h + 0.01);
    for (let j = i + 1; j < layout.nodes.length; j += 1) {
      assert.equal(rectsOverlap(p.box, layout.nodes[j].box), false, p.id + ' 与 ' + layout.nodes[j].id + ' 重叠');
    }
  }
  // 每条可见的边都连接存在的节点。
  for (const e of layout.edges) {
    assert.ok(layout.byId.has(e.from) && layout.byId.has(e.to));
  }
});

test('布局：折叠隐藏后代并标出数量；聚焦时出现“上一级”入口', () => {
  const index = buildIndex(snapshotOf(tree()));
  const folded = computeLayout(index, { focusId: 'root', collapsed: ['a'] });
  assert.equal(folded.byId.get('a')?.hidden, 5);
  for (const id of A_SUBTREE.slice(1)) assert.equal(folded.byId.has(id), false);

  const focus = computeLayout(index, { focusId: 'a1', collapsed: [] });
  assert.equal(focus.stub?.id, 'a');
  assert.equal(focus.byId.get('a1')?.depth, 0);
  assert.equal(focus.byId.get('a1x')?.depth, 1);
  assert.equal(focus.byId.has('a2'), false);
  assert.equal(focus.byId.has('root'), false);
});

test('布局：草稿只占位不落盘，位置跟在指定同级之后', () => {
  const index = buildIndex(snapshotOf(tree()));
  const draft = computeLayout(index, { focusId: 'root', collapsed: [], draft: { parentId: 'a', afterId: 'a1', storageType: 'folder' } });
  const d = draft.byId.get(DRAFT_ID);
  assert.ok(d);
  assert.equal(d.isDraft, true);
  assert.equal(d.parentId, 'a');
  const group = draft.groups.find((g) => g.parentId === 'a');
  assert.deepEqual(group?.blocks.map((b) => b.id), ['a1', DRAFT_ID, 'a2']);
});

test('布局：自由分支按世界坐标放入视图', () => {
  const index = buildIndex(snapshotOf(tree()));
  const world = computeLayout(index, { focusId: 'root', collapsed: [] });
  const withFree = computeLayout(index, { focusId: 'root', collapsed: [], free: true });
  const fr = withFree.byId.get('fr');
  assert.ok(fr);
  assert.equal(fr.isFreeRoot, true);
  assert.ok(Math.abs(fr.box.x + fr.box.w / 2 - 400) < 0.01);
  assert.ok(Math.abs(fr.box.y + fr.box.h / 2 + 300) < 0.01);

  // 聚焦别处时，自由分支相对焦点平移，世界坐标不变。
  const focusA = computeLayout(index, { focusId: 'a', collapsed: [], free: true, origin: { x: 100, y: 50 } });
  const fr2 = focusA.byId.get('fr');
  assert.ok(fr2);
  assert.ok(Math.abs(fr2.box.x + fr2.box.w / 2 - 300) < 0.01);
  assert.ok(Math.abs(fr2.box.y + fr2.box.h / 2 + 350) < 0.01);
  // 规范世界布局不含自由分支。
  assert.equal(world.byId.has('fr'), false);
});

test('落点：中央作为子主题，上下沿为插入线', () => {
  const index = buildIndex(snapshotOf(tree()));
  const layout = computeLayout(index, { focusId: 'root', collapsed: [] });
  const p = layout.byId.get('a2');
  assert.ok(p);
  const cx = p.box.x + p.box.w / 2;
  assert.deepEqual(hitTest(layout, cx, p.box.y + p.box.h / 2, new Set()), { kind: 'child', nodeId: 'a2' });
  assert.deepEqual(hitTest(layout, cx, p.box.y + p.box.h * 0.31, new Set()), { kind: 'child', nodeId: 'a2' });
  assert.deepEqual(hitTest(layout, cx, p.box.y + p.box.h * 0.69, new Set()), { kind: 'child', nodeId: 'a2' });

  const top = hitTest(layout, cx, p.box.y + p.box.h * 0.1, new Set());
  assert.equal(top.kind, 'insert');
  if (top.kind === 'insert') {
    assert.equal(top.parentId, 'a');
    assert.equal(top.index, 1);
    assert.equal(top.before, true);
    assert.equal(top.siblingId, 'a2');
  }
  const bottom = hitTest(layout, cx, p.box.y + p.box.h * 0.9, new Set());
  assert.equal(bottom.kind, 'insert');
  if (bottom.kind === 'insert') {
    assert.equal(bottom.parentId, 'a');
    assert.equal(bottom.index, 2);
    assert.equal(bottom.before, false);
    assert.equal(bottom.siblingId, 'a2');
  }
});

test('落点：同级块之间的空隙是插入线，其余空白放到画布', () => {
  const index = buildIndex(snapshotOf(tree()));
  const layout = computeLayout(index, { focusId: 'root', collapsed: [] });
  // 取同级最多的一侧。
  const g = layout.groups.filter((x) => x.parentId === 'root').sort((p, q) => q.blocks.length - p.blocks.length)[0];
  assert.ok(g && g.blocks.length >= 2);
  const y = (g.blocks[0].bottom + g.blocks[1].top) / 2;
  const t = hitTest(layout, g.blocks[1].left + 5, y, new Set());
  assert.equal(t.kind, 'insert');
  if (t.kind === 'insert') {
    assert.equal(t.parentId, 'root');
    assert.equal(t.index, 1);
    assert.equal(t.before, true);
    assert.equal(t.siblingId, g.blocks[1].id);
    assert.ok(t.lineY > g.blocks[0].bottom && t.lineY < g.blocks[1].top);
  }
  // 第一个块上方、最后一个块下方各留一个间隙：插到最前或最后。
  const head = hitTest(layout, g.blocks[0].left + 5, g.blocks[0].top - g.gap / 2, new Set());
  assert.equal(head.kind, 'insert');
  if (head.kind === 'insert') assert.equal(head.index, 0);
  const tail = hitTest(layout, g.blocks[0].left + 5, g.blocks[g.blocks.length - 1].bottom + g.gap / 2, new Set());
  assert.equal(tail.kind, 'insert');
  if (tail.kind === 'insert') {
    assert.equal(tail.index, g.blocks.length);
    assert.equal(tail.before, false);
  }
  const far = hitTest(layout, 0, layout.bounds.y + layout.bounds.h + 300, new Set());
  assert.deepEqual(far, { kind: 'free', x: 0, y: layout.bounds.y + layout.bounds.h + 300 });
});

test('落点：自己、自己的后代与紧邻原位都是无效落点', () => {
  const index = buildIndex(snapshotOf(tree()));
  const layout = computeLayout(index, { focusId: 'root', collapsed: [] });
  const drag = new Set(A_SUBTREE);
  for (const id of A_SUBTREE) {
    const p = layout.byId.get(id);
    assert.ok(p);
    const t = hitTest(layout, p.box.x + p.box.w / 2, p.box.y + p.box.h / 2, drag);
    assert.equal(t.kind, 'invalid', id);
    if (t.kind === 'invalid') assert.equal(t.reason, '不能放到自己或自己的下级');
  }
  // 紧贴自己主题框的上沿之外，同样无效，而不是“放到画布”。
  const a2 = layout.byId.get('a2');
  assert.ok(a2);
  const near = hitTest(layout, a2.box.x + a2.box.w / 2, a2.box.y - 8, drag);
  assert.equal(near.kind, 'invalid');
  // 同级空隙紧挨着被拖动的主题：放回原位。
  const g = layout.groups.find((x) => x.parentId === 'root' && x.blocks.some((b) => b.id === 'f'));
  assert.ok(g);
  const f = g.blocks.findIndex((b) => b.id === 'f');
  assert.ok(f >= 1, '示例树中 f 不在首位');
  const y = (g.blocks[f - 1].bottom + g.blocks[f].top) / 2;
  const same = hitTest(layout, g.blocks[f].left + 5, y, new Set(['f']));
  assert.equal(same.kind, 'invalid');
  if (same.kind === 'invalid') assert.equal(same.reason, '已经在该位置');
});

test('落点：紧贴主题框时按最近的边处理', () => {
  const index = buildIndex(snapshotOf(tree()));
  const layout = computeLayout(index, { focusId: 'root', collapsed: [] });
  const a2 = layout.byId.get('a2');
  assert.ok(a2);
  // a2 的块比主题框高（有两个子主题），框上方仍在块内：算插入线。
  assert.ok(a2.block.y < a2.box.y - 10);
  const above = hitTest(layout, a2.box.x + a2.box.w / 2, a2.box.y - 8, new Set());
  assert.equal(above.kind, 'insert');
  if (above.kind === 'insert') {
    assert.equal(above.siblingId, 'a2');
    assert.equal(above.before, true);
  }
  const below = hitTest(layout, a2.box.x + a2.box.w / 2, a2.box.y + a2.box.h + 8, new Set());
  assert.equal(below.kind, 'insert');
  if (below.kind === 'insert') {
    assert.equal(below.siblingId, 'a2');
    assert.equal(below.before, false);
  }
  // 叶子主题的左右两侧：作为子主题。
  const leaf = layout.byId.get('a1x');
  assert.ok(leaf);
  const cy = leaf.box.y + leaf.box.h / 2;
  assert.deepEqual(hitTest(layout, leaf.box.x + leaf.box.w + 10, cy, new Set()), { kind: 'child', nodeId: 'a1x' });
  assert.deepEqual(hitTest(layout, leaf.box.x - 10, cy, new Set()), { kind: 'child', nodeId: 'a1x' });
  // 离主题框超过容差就是空白。
  const away = hitTest(layout, leaf.box.x + leaf.box.w + 40, cy, new Set());
  assert.equal(away.kind, 'free');
});

test('放到画布：预览整棵分支并找最近的空位', () => {
  const index = buildIndex(snapshotOf(tree()));
  const d = layoutDetached(index, 'a', 0, 0, 'right', []);
  assert.deepEqual(d.nodes.map((n) => n.id).sort(), [...A_SUBTREE].sort());
  const root = d.nodes[0];
  assert.ok(Math.abs(root.box.x + root.box.w / 2) < 0.01 && Math.abs(root.box.y + root.box.h / 2) < 0.01);
  for (const n of d.nodes) {
    assert.ok(n.box.x >= d.block.x - 0.01 && n.box.y >= d.block.y - 0.01);
    assert.ok(n.box.x + n.box.w <= d.block.x + d.block.w + 0.01 && n.box.y + n.box.h <= d.block.y + d.block.h + 0.01);
  }

  const blockAt = (cx: number, cy: number) => ({ x: cx - 50, y: cy - 20, w: 100, h: 40 });
  assert.deepEqual(findFreeSpot({ x: 10, y: 20 }, blockAt, []), { x: 10, y: 20 });
  const obstacles = [{ x: -60, y: -40, w: 120, h: 80 }];
  const spot = findFreeSpot({ x: 0, y: 0 }, blockAt, obstacles);
  assert.ok(spot);
  const placed = blockAt(spot.x, spot.y);
  for (const o of obstacles) assert.equal(rectsOverlap(placed, o, 16), false);
  assert.ok(Math.hypot(spot.x, spot.y) < 200, '应当落在障碍物附近');
});

test('换行：中文逐字可断，西文按词断', () => {
  assert.deepEqual(wrapText('短标题', '400 13px', 400), ['短标题']);
  const cjk = wrapText('感知工程师面试知识库', '400 13px', 40);
  assert.ok(cjk.length > 1);
  assert.equal(cjk.join(''), '感知工程师面试知识库');
  const words = wrapText('camera calibration demo', '400 13px', 100);
  assert.ok(words.length > 1);
  assert.equal(words.join(' '), 'camera calibration demo');
  for (const line of words) assert.ok(line.length > 0);
});
