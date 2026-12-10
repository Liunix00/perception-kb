
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Session } from '../../electron/core/session';
import type { NodeRecord } from '../../electron/core/types';

/** 项目根目录：从当前文件向上找到含 package.json 的目录（源码与打包产物位置不同）。 */
function findRoot(start: string): string {
  let dir = start;
  for (;;) {
    if (fs.existsSync(path.join(dir, 'package.json'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) throw new Error('找不到项目根目录');
    dir = up;
  }
}

export const ROOT = findRoot(path.dirname(fileURLToPath(import.meta.url)));
// 测试文件并行运行，每个进程用自己的临时目录，避免互相清空。
const TMP = path.join(ROOT, 'tests/.tmp/run-' + process.pid);

let counter = 0;

export function tmpDir(prefix = 'lib'): string {
  fs.mkdirSync(TMP, { recursive: true });
  counter += 1;
  const dir = path.join(TMP, prefix + '-' + process.pid + '-' + counter);
  fs.rmSync(dir, { recursive: true, force: true });
  return dir;
}

export function cleanupTmp(): void {
  fs.rmSync(TMP, { recursive: true, force: true });
}

const sessions = new Set<Session>();

/** 登记会话；即使断言失败，结束时也会关闭文件监测器。 */
export function track<T extends Session>(session: T): T {
  sessions.add(session);
  return session;
}

export function closeAll(): void {
  for (const s of sessions) {
    try {
      s.close();
    } catch {
      /* 忽略 */
    }
  }
  sessions.clear();
  cleanupTmp();
}

export function newLibrary(): { session: Session; dir: string } {
  const dir = tmpDir();
  const session = track(new Session());
  session.create(dir);
  return { session, dir };
}

export function byTitle(session: Session, title: string): NodeRecord {
  const lib = session.lib;
  if (!lib) throw new Error('no library');
  const node = [...lib.nodes.values()].find((n) => n.title === title);
  if (!node) throw new Error('找不到主题：' + title);
  return node;
}

export function put(abs: string, content: string): string {
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
  return abs;
}

export function readJson(abs: string): any {
  return JSON.parse(fs.readFileSync(abs, 'utf8'));
}

export function titles(session: Session, parentId: string): string[] {
  const lib = session.lib;
  if (!lib) throw new Error('no library');
  return lib.childrenOf(parentId).map((id) => lib.nodes.get(id)?.title ?? id);
}
