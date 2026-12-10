// 命令行验收用的基础库（当前磁盘格式）：别名、同名候选、回收站主题与一份已登记资料。
// 由 tests/cli/acceptance.mjs 打包后载入；每个验收场景在自己的临时目录里建一份。

import fs from 'node:fs';
import path from 'node:path';
import { Session } from '../../electron/core/session';
import type { NodeRecord } from '../../electron/core/types';
import { makePdf, readNode, writeFile } from '../e2e/fixtures';

export interface AcceptanceBase {
  dir: string;
  libraryId: string;
  /** 逻辑名 → 节点 ID：root / cal / ff / mono / zhang / homo / dupCal / stereo / dupFf / trashed。 */
  ids: Record<string, string>;
  /** 张正友标定里那份已登记论文的资料 ID。 */
  paperItemId: string;
  /** 主题目录的绝对路径；纯文字主题返回 null。 */
  dirOf(key: string): string | null;
  /** 主题目录内某个相对路径的绝对路径。 */
  fileOf(key: string, rel: string): string;
  /** 直接从磁盘读取节点记录。 */
  node(key: string): NodeRecord;
}

export function buildAcceptanceBase(dir: string): AcceptanceBase {
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(dir), { recursive: true });
  const s = new Session();
  s.create(dir);
  const lib = s.lib!;
  const libraryId = lib.map.libraryId;
  const ids: Record<string, string> = { root: lib.map.rootNodeId };

  const add = (key: string, parent: string, title: string, storageType: 'folder' | 'text', kind: string): string => {
    const r = s.addNode({ parentId: ids[parent], title, storageType, kind }) as { node: NodeRecord };
    ids[key] = r.node.id;
    return r.node.id;
  };

  add('cal', 'root', 'Calibration、线性代数与矩阵变换', 'folder', '方向');
  add('ff', 'root', 'FF Stereo', 'folder', '方向');
  add('mono', 'cal', '单目标定', 'folder', '方法');
  add('zhang', 'mono', '张正友标定', 'folder', '算法');
  add('homo', 'cal', '平面单应性', 'text', '概念');
  add('dupCal', 'cal', '标定误差', 'text', '问题');
  add('stereo', 'ff', '双目标定', 'folder', '方法');
  add('dupFf', 'ff', '标定误差', 'text', '问题');
  add('trashed', 'cal', '旧标定笔记', 'text', '笔记');

  s.updateNode(ids.zhang, { aliases: ['Zhang calibration', '平面标定法'] });
  s.updateNode(ids.homo, { aliases: ['Planar homography'] });
  s.addLink(ids.zhang, { type: 'uses', targetNodeId: ids.homo });

  const zhangDir = lib.topicDir(ids.zhang)!;
  writeFile(path.join(zhangDir, '标定论文.pdf'), makePdf(['Page 1: A Flexible New Technique for Camera Calibration']));
  s.refresh();
  const paperItemId = (
    s.registerItem(ids.zhang, { path: '标定论文.pdf', humanSummary: '用不同姿态的平面标定板估计相机参数。' }) as { itemId: string }
  ).itemId;

  s.trash(ids.trashed);
  // 基础库不携带可撤销的历史，验收从干净的状态开始。
  s.clearHistory();
  s.close();

  return {
    dir,
    libraryId,
    ids,
    paperItemId,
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

export interface RecoveryResult {
  /** 恢复流程给出的可读说明；没有待恢复操作时为 null。 */
  note: string | null;
  pending: boolean;
  undoCount: number;
  redoCount: number;
  revision: string;
}

/**
 * 模拟“维护者在桌面端打开这个库”：应用加载期修补，并处理上次未确认完成的操作
 * （能补完就补完，否则回退）。命令行只读命令不会做这些事。
 */
export function recoverLibrary(dir: string): RecoveryResult {
  const s = new Session();
  const snapshot = s.open(dir);
  const journal = s.journal!;
  const out: RecoveryResult = {
    note: s.recoveryNote,
    pending: journal.data.pending !== null,
    undoCount: journal.data.undo.length,
    redoCount: journal.data.redo.length,
    revision: snapshot.revision,
  };
  s.close();
  return out;
}
