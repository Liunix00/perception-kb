// 输出约定：标准输出恒为一个 UTF-8 JSON 对象；人读摘要只在交互式终端走标准错误。

import { EXIT_CODES, type CliError } from './errors';

export interface OutputMode {
  /** 紧凑单行 JSON，且不向标准错误写人读摘要。 */
  json: boolean;
  verbose: boolean;
}

export function writeResult(data: unknown, mode: OutputMode): void {
  const payload = { ok: true, data };
  process.stdout.write((mode.json ? JSON.stringify(payload) : JSON.stringify(payload, null, 2)) + '\n');
}

export function writeFailure(err: CliError, mode: OutputMode): number {
  const payload = { ok: false, error: { code: err.code, message: err.message, details: err.details } };
  process.stdout.write((mode.json ? JSON.stringify(payload) : JSON.stringify(payload, null, 2)) + '\n');
  return EXIT_CODES[err.code] ?? 1;
}

/** 人读摘要：只在标准输出是终端且没有 --json 时出现。 */
export function writeHuman(lines: readonly string[], mode: OutputMode): void {
  if (mode.json || !process.stderr.isTTY) return;
  for (const line of lines) process.stderr.write(line + '\n');
}

export function debug(message: string, mode: OutputMode): void {
  if (mode.verbose) process.stderr.write('[wmind] ' + message + '\n');
}

/** 帮助与版本：默认给人读的纯文本；--json 时仍是一个 JSON 对象。 */
export function writePlain(text: string, data: unknown, mode: OutputMode): void {
  if (mode.json) writeResult(data, mode);
  else process.stdout.write(text);
}
