
// 本机最近打开过的知识库（不属于任何库）。

import fs from 'node:fs';
import path from 'node:path';

export interface RecentEntry {
  dir: string;
  name: string;
  lastOpened: string;
}

const MAX = 12;

export class RecentStore {
  private readonly file: string;
  private entries: RecentEntry[] = [];

  constructor(userDataDir: string) {
    this.file = path.join(userDataDir, 'recent.json');
    try {
      const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8')) as RecentEntry[];
      if (Array.isArray(parsed)) this.entries = parsed.filter((e) => e && typeof e.dir === 'string');
    } catch {
      this.entries = [];
    }
  }

  list(): RecentEntry[] {
    return this.entries.filter((e) => fs.existsSync(path.join(e.dir, 'map.json')));
  }

  touch(dir: string, name: string): void {
    const abs = path.resolve(dir);
    this.entries = [{ dir: abs, name, lastOpened: new Date().toISOString() }, ...this.entries.filter((e) => path.resolve(e.dir) !== abs)].slice(
      0,
      MAX,
    );
    this.save();
  }

  remove(dir: string): void {
    const abs = path.resolve(dir);
    this.entries = this.entries.filter((e) => path.resolve(e.dir) !== abs);
    this.save();
  }

  private save(): void {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file, JSON.stringify(this.entries, null, 2) + '\n');
    } catch {
      /* 记录失败不影响使用 */
    }
  }
}
