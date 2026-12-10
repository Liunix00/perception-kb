// 帮助与版本：给人读的纯文本，以及 --json 时的结构化内容。

import { COMMANDS } from './args';
import { EXIT_CODES, type ErrorCode } from './errors';
import { BATCH_SCHEMA_VERSION, CLI_CONTRACT_VERSION, CLI_NAME, CLI_VERSION } from './version';

const GLOBAL_OPTIONS = [
  { flag: '--library <绝对路径>', text: '库根目录的绝对路径；每次调用都必须写' },
  { flag: '--json', text: '标准输出为紧凑单行 JSON，且不在标准错误写人读摘要' },
  { flag: '--verbose', text: '把调试信息写到标准错误' },
  { flag: '--help / -h', text: '显示帮助；也可写成 wmind help <命令>' },
  { flag: '--version / -V', text: '显示版本与契约版本' },
];

const ERROR_TEXTS: Record<ErrorCode, string> = {
  INVALID_ARGUMENT: '参数或命令不对',
  LIBRARY_NOT_FOUND: '目录不存在，或不是知识库',
  LIBRARY_UNSUPPORTED: '库格式版本高于命令行支持的版本',
  LIBRARY_UNHEALTHY: '库有严重体检问题、只读，或有元数据待修补',
  RECOVERY_REQUIRED: '有未确认完成的操作，需要先恢复',
  INVALID_BATCH: '批次结构、目标、批内依赖或源文件不合格',
  BASE_REVISION_CONFLICT: '批次基线或库修订与预期不一致',
  PREVIEW_MISMATCH: '预览令牌与当前实际状态不一致',
  BATCH_ID_CONFLICT: '批次 ID 已被另一份内容使用，或该批次已撤销',
  BATCH_NOT_FOUND: '没有这个批次的回执',
  BUSY: '库正被另一个写入占用',
  UNDO_CONFLICT: '批次当前不可撤销，或值与文件已被改动',
  IO_ERROR: '读写失败',
  INTERNAL_ERROR: '未预期的内部错误',
};

const OPTION_HINTS: Record<string, string> = {
  query: '--query <关键词>',
  id: '--id <ID>',
  file: '--file <batch.json>',
  'preview-token': '--preview-token <令牌>',
};

function commandLine(spec: (typeof COMMANDS)[number]): string {
  const parts = spec.path.join(' ');
  const options = spec.required.map((r) => OPTION_HINTS[r] ?? '--' + r);
  const flags = spec.flags.map((f) => '[--' + f + ']');
  return [parts, ...options, ...flags].join(' ');
}

export function versionText(): string {
  return `${CLI_NAME} ${CLI_VERSION}（cliContractVersion=${CLI_CONTRACT_VERSION}，batchSchemaVersion=${BATCH_SCHEMA_VERSION}）\n`;
}

export function versionData(): Record<string, unknown> {
  return {
    name: CLI_NAME,
    version: CLI_VERSION,
    cliContractVersion: CLI_CONTRACT_VERSION,
    batchSchemaVersion: BATCH_SCHEMA_VERSION,
    node: process.version,
  };
}

export function helpData(path: string[]): Record<string, unknown> {
  const spec = COMMANDS.find((c) => c.path.length === path.length && c.path.every((p, i) => p === path[i])) ?? null;
  return {
    ...versionData(),
    commands: COMMANDS.map((c) => ({
      command: c.path.join(' '),
      usage: commandLine(c),
      summary: c.summary,
      options: c.required.map((r) => '--' + r),
      flags: c.flags.map((f) => '--' + f),
    })),
    ...(spec ? { command: spec.path.join(' '), options: spec.required.map((r) => '--' + r), flags: spec.flags.map((f) => '--' + f) } : {}),
    globalOptions: GLOBAL_OPTIONS,
    errorCodes: Object.fromEntries(
      (Object.keys(EXIT_CODES) as ErrorCode[]).map((code) => [code, { exitCode: EXIT_CODES[code], text: ERROR_TEXTS[code] }]),
    ),
    output: {
      success: '{"ok":true,"data":{...}}',
      failure: '{"ok":false,"error":{"code":"...","message":"...","details":{...}}}',
      stdout: '恒为一个 UTF-8 JSON 对象；--json 时为紧凑单行',
      stderr: '调试信息与人读摘要（人读摘要只在交互式终端出现）',
    },
    batchOperations: ['topic.create', 'resource.addFile', 'resource.addExternal', 'link.add'],
  };
}

export function helpText(path: string[]): string {
  const spec = COMMANDS.find((c) => c.path.length === path.length && c.path.every((p, i) => p === path[i])) ?? null;
  const lines: string[] = [];
  if (spec) {
    lines.push(`${CLI_NAME} ${spec.path.join(' ')} — ${spec.summary}`);
    lines.push('');
    lines.push('用法：');
    lines.push('  ' + CLI_NAME + ' ' + commandLine(spec) + ' --library <绝对库路径> [--json]');
    lines.push('');
    lines.push('参数：');
    for (const r of spec.required) lines.push('  ' + (OPTION_HINTS[r] ?? '--' + r));
    for (const f of spec.flags) lines.push('  --' + f);
    lines.push('');
    lines.push('通用参数：');
    for (const o of GLOBAL_OPTIONS) lines.push('  ' + o.flag.padEnd(24) + o.text);
    lines.push('');
    lines.push('运行 ' + CLI_NAME + ' --help 查看全部命令、输出约定与错误码。');
    return lines.join('\n') + '\n';
  }

  lines.push(`${CLI_NAME} — WMIND 感知知识库命令行入口（只读查询 + 受控批次写入）`);
  lines.push('');
  lines.push('用法：');
  lines.push('  ' + CLI_NAME + ' <命令> --library <绝对库路径> [--json]');
  lines.push('');
  lines.push('命令：');
  for (const c of COMMANDS) lines.push('  ' + commandLine(c).padEnd(58) + c.summary);
  lines.push('');
  lines.push('通用参数：');
  for (const o of GLOBAL_OPTIONS) lines.push('  ' + o.flag.padEnd(24) + o.text);
  lines.push('');
  lines.push('输出约定：');
  lines.push('  成功：{"ok":true,"data":{...}}');
  lines.push('  失败：{"ok":false,"error":{"code":"...","message":"...","details":{...}}}，退出码非 0');
  lines.push('  标准输出恒为一个 UTF-8 JSON 对象；--json 时为紧凑单行，且不写人读摘要。');
  lines.push('  默认按两格缩进输出；交互式终端下人读摘要写到标准错误。');
  lines.push('');
  lines.push('错误码与退出码：');
  for (const code of Object.keys(EXIT_CODES) as ErrorCode[]) {
    lines.push('  ' + code.padEnd(24) + String(EXIT_CODES[code]).padEnd(4) + ERROR_TEXTS[code]);
  }
  lines.push('');
  lines.push('只读与并发：');
  lines.push('  status、search、topic get、batch validate、batch preview、batch get 只读：');
  lines.push('  不修补 JSON、不登记新文件、不推进日志恢复、不启动文件监测。');
  lines.push('  batch apply 与 batch undo 按库根串行（.local/cli-lock），拿不到锁报 BUSY；');
  lines.push('  首版要求目标库的桌面端处于关闭状态。');
  lines.push('');
  lines.push('批次 v1（batch.json）：');
  lines.push('  顶层：schemaVersion(1)、batchId、libraryId、baseRevision、taskId、operations');
  lines.push('  操作：topic.create、resource.addFile、resource.addExternal、link.add');
  lines.push('  指针：{"id":"已有ID"} 或 {"ref":"批内别名"}，二选一');
  lines.push('  每条资料必须带五段 aiSummary；00-导读与结论.md 豁免。');
  lines.push('  令牌绑定库根、库 ID、修订、目录现状、批次内容、源文件指纹与写入计划。');
  lines.push('');
  lines.push('示例：');
  lines.push('  ' + CLI_NAME + ' status --library G:\\MINIMAX\\WMIND\\cli-acceptance-kb --json');
  lines.push('  ' + CLI_NAME + ' search --query 标定 --library G:\\MINIMAX\\WMIND\\cli-acceptance-kb --json');
  lines.push('  ' + CLI_NAME + ' batch preview --file .\\batch.json --library G:\\MINIMAX\\WMIND\\cli-acceptance-kb --json');
  return lines.join('\n') + '\n';
}
