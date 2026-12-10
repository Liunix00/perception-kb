// 内容哈希与稳定序列化：预览令牌、批次内容与计划指纹都建立在它们之上。

import crypto from 'node:crypto';
import fs from 'node:fs';
import { fingerprintFile } from '../../electron/core/fsutil';

export function sha256Hex(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

/** 递归按键名排序的稳定序列化：同一份内容不论书写顺序如何，哈希都相同。 */
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return '[' + value.map((v) => stableStringify(v)).join(',') + ']';
  const obj = value as Record<string, unknown>;
  return (
    '{' +
    Object.keys(obj)
      .sort()
      .map((k) => JSON.stringify(k) + ':' + stableStringify(obj[k]))
      .join(',') +
    '}'
  );
}

export function base64urlEncode(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64url');
}

export function base64urlDecode(text: string): string {
  return Buffer.from(text, 'base64url').toString('utf8');
}

/** 小于这个大小的文件按全文算 sha256；更大的文件退回核心的采样指纹。 */
export const FULL_HASH_LIMIT = 32 * 1024 * 1024;

/** 与修改时间无关的内容指纹：同一份内容在任何时候算出来都一样。 */
export function contentHash(abs: string, st: fs.Stats): string {
  if (st.size <= FULL_HASH_LIMIT) {
    return 'sha256:' + crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex');
  }
  return fingerprintFile(abs, st);
}
