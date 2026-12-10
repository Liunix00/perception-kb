
// 端到端测试用的示例库与示例文件。打包成 tests/.tmp/e2e/fixtures.mjs 后由 run.mjs 载入。

import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { Session } from '../../electron/core/session';
import type { NodeRecord } from '../../electron/core/types';

/** 生成一份合法的多页 PDF（每页一行文字），用于预览与替换测试。 */
export function makePdf(pages: string[]): Buffer {
  const objs: string[] = [];
  const kids: number[] = [];
  let next = 4;
  for (let i = 0; i < pages.length; i += 1) {
    kids.push(next);
    next += 2;
  }
  objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objs[2] = '<< /Type /Pages /Kids [' + kids.map((k) => k + ' 0 R').join(' ') + '] /Count ' + pages.length + ' >>';
  objs[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  for (let i = 0; i < pages.length; i += 1) {
    const pid = kids[i];
    const cid = pid + 1;
    const text = pages[i].replace(/([()\\])/g, '\\$1');
    const content = 'BT /F1 18 Tf 40 120 Td (' + text + ') Tj ET\n';
    objs[pid] = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents ' + cid + ' 0 R /Resources << /Font << /F1 3 0 R >> >> >>';
    objs[cid] = '<< /Length ' + Buffer.byteLength(content) + ' >>\nstream\n' + content + 'endstream';
  }
  let out = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (let i = 1; i < objs.length; i += 1) {
    offsets[i] = Buffer.byteLength(out);
    out += i + ' 0 obj\n' + objs[i] + '\nendobj\n';
  }
  const xrefStart = Buffer.byteLength(out);
  out += 'xref\n0 ' + objs.length + '\n0000000000 65535 f \n';
  for (let i = 1; i < objs.length; i += 1) out += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
  out += 'trailer\n<< /Size ' + objs.length + ' /Root 1 0 R >>\nstartxref\n' + xrefStart + '\n%%EOF\n';
  return Buffer.from(out, 'utf8');
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c ^= buf[i];
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  return (c ^ 0xffffffff) >>> 0;
}

/** 生成一张小 PNG（棋盘格），用于图片预览测试。 */
export function makePng(w = 24, h = 24): Buffer {
  const chunk = (type: string, data: Buffer): Buffer => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 0 + 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y += 1) {
    const row = y * (w * 3 + 1);
    raw[row] = 0;
    for (let x = 0; x < w; x += 1) {
      const dark = ((x >> 2) + (y >> 2)) % 2 === 0;
      raw[row + 1 + x * 3] = dark ? 30 : 235;
      raw[row + 2 + x * 3] = dark ? 90 : 235;
      raw[row + 3 + x * 3] = dark ? 200 : 235;
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

export interface Sample {
  dir: string;
  /** 逻辑名 → 节点 ID。 */
  ids: Record<string, string>;
  /** 主题目录的绝对路径；纯文字主题返回 null。 */
  dirOf(key: string): string | null;
  /** 主题目录内某个相对路径的绝对路径。 */
  fileOf(key: string, rel: string): string;
  /** 读取节点记录。 */
  node(key: string): NodeRecord;
}

export function writeFile(abs: string, data: string | Buffer): void {
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, data);
}

/**
 * 示例库：总根、六个方向，以及 Calibration 与 FF Stereo 下的若干主题。
 * 张正友标定带一篇两页 PDF、一份笔记和一个演示工程；双目标定带一篇论文；
 * SLAM 下有资料型子主题「视觉里程计」；三维重建带一个含大量源码的工程。
 */
export function buildSample(dir: string): Sample {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const s = new Session();
  s.create(dir);
  const lib = s.lib!;
  const ids: Record<string, string> = {};
  const find = (prefix: string): NodeRecord => [...lib.nodes.values()].find((n) => n.title.startsWith(prefix))!;
  ids.root = lib.map.rootNodeId;
  ids.camera = find('Camera').id;
  ids.cal = find('Calibration').id;
  ids.ff = find('FF Stereo').id;
  ids.yolo = find('YOLO').id;
  ids.fp = find('FoundationPose').id;
  ids.ros = find('ROS').id;

  const add = (key: string, parent: string, title: string, storageType: 'folder' | 'text', kind?: string): string => {
    const r = s.addNode({ parentId: ids[parent], title, storageType, kind }) as { node: NodeRecord };
    ids[key] = r.node.id;
    return r.node.id;
  };

  add('mono', 'cal', '单目标定', 'folder', '方法');
  add('zhang', 'mono', '张正友标定', 'folder', '算法');
  add('diag', 'cal', '误差诊断', 'text', '问题');
  add('homo', 'cal', '平面单应性', 'text', '概念');
  add('stereo', 'ff', '双目标定', 'folder', '方法');
  add('epipolar', 'stereo', '极线几何', 'text', '概念');
  add('disparity', 'stereo', '视差计算', 'folder', '算法');
  add('depth', 'stereo', '深度标定', 'text', '概念');
  add('slam', 'ff', 'SLAM', 'text', '方法');
  add('loop', 'slam', '回环检测', 'text', '算法');
  add('vo', 'slam', '视觉里程计', 'folder', '方法');
  add('feat', 'vo', '特征匹配', 'text', '概念');
  add('recon', 'ff', '三维重建', 'folder', '方法');
  add('small', 'yolo', '小目标漏检', 'text', '问题');

  s.updateNode(ids.homo, { aliases: ['Planar homography', '单应矩阵'] });
  s.updateNode(ids.zhang, { aliases: ['Zhang calibration', '平面标定法'] });
  s.addLink(ids.zhang, { type: 'uses', targetNodeId: ids.homo });
  s.addLink(ids.stereo, { type: 'uses', targetNodeId: ids.homo });

  // 模拟用户从资源管理器直接放进主题目录的文件。
  const zhangDir = lib.topicDir(ids.zhang)!;
  writeFile(path.join(zhangDir, '标定论文.pdf'), makePdf(['Page 1: A Flexible New Technique for Camera Calibration', 'Page 2: Experiments and results']));
  writeFile(path.join(zhangDir, '笔记.md'), '# 标定笔记\n\n标定板姿态越多，约束越充分。\n');
  writeFile(path.join(zhangDir, 'calibration-demo', 'README.md'), '# 平面标定演示工程\n\n运行：python src/main.py\n');
  writeFile(path.join(zhangDir, 'calibration-demo', 'src', 'main.py'), 'print("reprojection error: 0.31 px")\n');
  writeFile(path.join(zhangDir, 'calibration-demo', 'data', 'board.png'), makePng());

  const stereoDir = lib.topicDir(ids.stereo)!;
  writeFile(path.join(stereoDir, '双目标定论文.pdf'), makePdf(['Page 1: Stereo camera calibration', 'Page 2: Epipolar geometry']));

  const voDir = lib.topicDir(ids.vo)!;
  writeFile(path.join(voDir, '里程计笔记.md'), '# 视觉里程计\n\n特征点匹配后，用对极几何恢复相对位姿。\n');

  const reconDir = lib.topicDir(ids.recon)!;
  writeFile(path.join(reconDir, 'reconstruction-demo', 'README.md'), '# 三维重建演示工程\n\n运行：python src/main.py\n');
  for (let i = 0; i < 60; i += 1) {
    writeFile(path.join(reconDir, 'reconstruction-demo', 'src', 'module_' + String(i).padStart(2, '0') + '.py'), '# module ' + i + '\n');
  }
  for (let i = 0; i < 40; i += 1) {
    writeFile(path.join(reconDir, 'reconstruction-demo', 'data', 'scan_' + String(i).padStart(2, '0') + '.json'), '{"index": ' + i + '}\n');
  }
  s.refresh();

  // 示例库里的资料都已写好人工摘要并确认登记；没登记的只算“未登记”。
  const register = (topicId: string, name: string, summary: string): string =>
    (s.registerItem(topicId, { path: name, humanSummary: summary }) as { itemId: string }).itemId;
  const paperId = register(ids.zhang, '标定论文.pdf', '用不同姿态的平面标定板估计相机参数，可用于解释采集姿态的选择。');
  register(ids.zhang, '笔记.md', '标定板姿态越多，约束越充分。');
  const demoId = register(ids.zhang, 'calibration-demo', '平面标定演示工程，入口是 README.md。');
  register(ids.stereo, '双目标定论文.pdf', '双目标定与极线几何的基本流程。');
  register(ids.vo, '里程计笔记.md', '特征点匹配后，用对极几何恢复相对位姿。');
  register(ids.recon, 'reconstruction-demo', '三维重建演示工程，含大量源码与数据。');

  s.updateItem(ids.zhang, demoId, { kind: 'project', entryPoint: 'README.md' });
  s.updateItem(ids.zhang, paperId, {
    notes: '面试追问：为什么至少需要三个不同姿态？',
    source: { url: 'https://doi.org/10.1109/34.888718' },
  });
  // 示例库本身不携带可撤销的历史，测试从干净的状态开始。
  s.clearHistory();
  s.close();

  return {
    dir,
    ids,
    dirOf: (key) => {
      const folder = readNode(dir, ids[key]).folder;
      return folder ? path.join(dir, folder) : null;
    },
    fileOf: (key, rel) => {
      const folder = readNode(dir, ids[key]).folder;
      if (!folder) throw new Error(key + ' 是纯文字主题，没有目录');
      return path.join(dir, folder, rel);
    },
    node: (key) => readNode(dir, ids[key]),
  };
}

/** 直接从磁盘读取节点记录（不经过会话）。 */
export function readNode(dir: string, id: string): NodeRecord {
  return JSON.parse(fs.readFileSync(path.join(dir, 'nodes', id + '.json'), 'utf8')) as NodeRecord;
}

/** 读取主题清单。 */
export function readCatalog(dir: string, id: string): { formatVersion: number; topicId: string; items: Record<string, unknown>[] } {
  const folder = readNode(dir, id).folder;
  if (!folder) throw new Error('该主题没有目录');
  return JSON.parse(fs.readFileSync(path.join(dir, folder, 'catalog.json'), 'utf8'));
}

/** 读取全部回收清单。 */
export function readTrash(dir: string): Record<string, unknown>[] {
  const root = path.join(dir, 'trash');
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root)
    .map((name) => path.join(root, name, 'manifest.json'))
    .filter((f) => fs.existsSync(f))
    .map((f) => JSON.parse(fs.readFileSync(f, 'utf8')) as Record<string, unknown>);
}

export interface JournalView {
  undo: { type: string; label: string }[];
  redo: { type: string; label: string }[];
  pending: unknown | null;
}

/** 读取本机操作日志（撤销历史与未完成的操作）。 */
export function readJournal(dir: string): JournalView {
  const file = path.join(dir, '.local', 'journal.json');
  if (!fs.existsSync(file)) return { undo: [], redo: [], pending: null };
  const data = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<JournalView>;
  return { undo: data.undo ?? [], redo: data.redo ?? [], pending: data.pending ?? null };
}

/**
 * 模拟保存中断：把一个分支移入回收站时，写完第一份 JSON 就“断电”。
 * 磁盘上留下写了一半的操作和日志里的待完成记录，由下次打开时恢复。
 */
export function simulateCrash(dir: string, nodeId: string): { crashed: boolean; message: string } {
  const s = new Session();
  s.open(dir);
  s.crashMode = true;
  s.faultAfterWrites = 1;
  let crashed = false;
  let message = '';
  try {
    s.trash(nodeId);
  } catch (err) {
    crashed = true;
    message = (err as Error).message;
  }
  s.close();
  return { crashed, message };
}

/** 复制整库（不含 .local），模拟另一台电脑或另一个盘符。 */
export function copyLibrary(src: string, dest: string): void {
  fs.rmSync(dest, { recursive: true, force: true });
  fs.cpSync(src, dest, { recursive: true, filter: (s) => path.basename(s) !== '.local' });
}
