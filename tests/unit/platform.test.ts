// 与操作系统相关的纯逻辑：预览地址换算、原子写入在 Windows 上的重试。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathFromPreviewUrl, previewUrl } from '../../electron/core/paths';
import { writeFileAtomic } from '../../electron/core/fsutil';

/** 临时把 process.platform 换成指定平台，返回还原函数。 */
function withPlatform(platform: string): () => void {
  const original = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
  return () => {
    if (original) Object.defineProperty(process, 'platform', original);
  };
}

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'kb-platform-'));
}

test('预览地址：macOS / Linux 绝对路径往返一致，特殊字符不丢', () => {
  const restore = withPlatform('darwin');
  try {
    const abs = '/Users/张三/知识库/topics/n-1__标定 论文/#1 目录？/a b#c?d%e.pdf';
    const url = previewUrl(abs);
    assert.ok(url.startsWith('kbfile://kb/'), url);
    assert.ok(!url.includes(' '), '空格必须编码');
    assert.equal(pathFromPreviewUrl(url), abs);
  } finally {
    restore();
  }
});

test('预览地址：Windows 盘符与网络共享往返一致', () => {
  const restore = withPlatform('win32');
  try {
    assert.equal(previewUrl('C:\\Users\\a b\\x.pdf'), 'kbfile://kb/C%3A/Users/a%20b/x.pdf');
    const drive = 'C:\\Users\\张三\\知识库\\topics\\n-1__标定\\论文 a.pdf';
    assert.equal(pathFromPreviewUrl(previewUrl(drive)), 'C:/Users/张三/知识库/topics/n-1__标定/论文 a.pdf');

    const unc = '\\\\server\\share\\知识库\\topics\\n-2__重建\\demo.py';
    assert.ok(previewUrl(unc).startsWith('kbfile://kb/__unc__/server/share/'));
    assert.equal(pathFromPreviewUrl(previewUrl(unc)), unc);
  } finally {
    restore();
  }
});

test('预览地址：盘符开头的路径在任何平台都还原成 Windows 形式', () => {
  assert.equal(pathFromPreviewUrl('kbfile://kb/C%3A/Users/a%20b/x.pdf'), 'C:/Users/a b/x.pdf');
});

test('原子写入：目标被短暂占用（EPERM）时重试改名，不留临时文件', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'node.json');
  const real = fs.renameSync;
  let calls = 0;
  (fs as unknown as { renameSync: unknown }).renameSync = (...args: unknown[]) => {
    calls++;
    if (calls <= 2) {
      const err = new Error('EPERM: operation not permitted') as NodeJS.ErrnoException;
      err.code = 'EPERM';
      throw err;
    }
    return (real as (...a: unknown[]) => void)(...args);
  };
  try {
    writeFileAtomic(file, '{"ok":true}');
  } finally {
    (fs as unknown as { renameSync: unknown }).renameSync = real;
  }
  assert.equal(calls, 3);
  assert.equal(fs.readFileSync(file, 'utf8'), '{"ok":true}');
  assert.deepEqual(fs.readdirSync(dir), ['node.json']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('原子写入：其他错误不重试，临时文件被清掉', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'node.json');
  const real = fs.renameSync;
  let calls = 0;
  (fs as unknown as { renameSync: unknown }).renameSync = () => {
    calls++;
    const err = new Error('ENOSPC: no space left on device') as NodeJS.ErrnoException;
    err.code = 'ENOSPC';
    throw err;
  };
  try {
    assert.throws(() => writeFileAtomic(file, 'x'), /ENOSPC/);
  } finally {
    (fs as unknown as { renameSync: unknown }).renameSync = real;
  }
  assert.equal(calls, 1);
  assert.deepEqual(fs.readdirSync(dir), []);
  fs.rmSync(dir, { recursive: true, force: true });
});
