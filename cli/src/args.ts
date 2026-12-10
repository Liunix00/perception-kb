// 参数解析：命令、通用参数与各命令自己的参数。未知参数与缺少参数都按 INVALID_ARGUMENT 报出。

import path from 'node:path';
import { CliError } from './errors';

export interface CommandSpec {
  path: string[];
  /** 布尔开关。 */
  flags: string[];
  /** 必填的取值参数。 */
  required: string[];
  summary: string;
}

export const COMMANDS: CommandSpec[] = [
  { path: ['status'], flags: [], required: [], summary: '读取库状态、体检问题与可写性' },
  { path: ['search'], flags: ['include-trash'], required: ['query'], summary: '按关键词搜索主题与资料' },
  { path: ['topic', 'get'], flags: [], required: ['id'], summary: '读取单个主题、资料清单与导读' },
  { path: ['batch', 'validate'], flags: [], required: ['file'], summary: '校验批次文件，不写库' },
  { path: ['batch', 'preview'], flags: [], required: ['file'], summary: '生成写入计划与预览令牌，不写库' },
  { path: ['batch', 'apply'], flags: [], required: ['file', 'preview-token'], summary: '按预览令牌整批写入' },
  { path: ['batch', 'get'], flags: [], required: ['id'], summary: '查询批次回执与已知状态' },
  { path: ['batch', 'undo'], flags: [], required: ['id'], summary: '整批撤销已应用的批次' },
];

const VALUE_OPTIONS = new Set(['library', 'query', 'id', 'file', 'preview-token']);
const BOOLEAN_OPTIONS = new Set(['json', 'verbose', 'include-trash']);

export interface ParsedArgs {
  /** 命令路径，如 ['batch', 'apply']；帮助或版本时可能只是命令前缀。 */
  path: string[];
  library: string | null;
  json: boolean;
  verbose: boolean;
  help: boolean;
  version: boolean;
  options: Record<string, string>;
  flags: Record<string, boolean>;
}

function specFor(parts: string[]): CommandSpec | null {
  return COMMANDS.find((c) => c.path.length === parts.length && c.path.every((p, i) => p === parts[i])) ?? null;
}

function isCommandPrefix(parts: string[]): boolean {
  return COMMANDS.some((c) => parts.length <= c.path.length && parts.every((p, i) => p === c.path[i]));
}

export function parseArgs(argv: string[]): ParsedArgs {
  const positional: string[] = [];
  const options: Record<string, string> = {};
  const flags: Record<string, boolean> = {};
  let help = false;
  let version = false;

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (token === '-h') {
      help = true;
      continue;
    }
    if (token === '-V') {
      version = true;
      continue;
    }
    if (token.startsWith('--')) {
      const eq = token.indexOf('=');
      const name = eq >= 0 ? token.slice(2, eq) : token.slice(2);
      const inline = eq >= 0 ? token.slice(eq + 1) : null;
      if (name === 'help') {
        help = true;
        continue;
      }
      if (name === 'version') {
        version = true;
        continue;
      }
      if (BOOLEAN_OPTIONS.has(name)) {
        if (inline !== null) throw new CliError('INVALID_ARGUMENT', `参数 --${name} 不接受取值`, { flag: name });
        flags[name] = true;
        continue;
      }
      if (!VALUE_OPTIONS.has(name)) {
        throw new CliError('INVALID_ARGUMENT', `未知参数 --${name}`, { flag: name, nextStep: '运行 wmind --help 查看可用参数' });
      }
      let value = inline;
      if (value === null) {
        const next = argv[i + 1];
        if (next === undefined || next.startsWith('--')) {
          throw new CliError('INVALID_ARGUMENT', `参数 --${name} 缺少取值`, { flag: name });
        }
        value = next;
        i += 1;
      }
      if (options[name] !== undefined) throw new CliError('INVALID_ARGUMENT', `参数 --${name} 重复出现`, { flag: name });
      options[name] = value;
      continue;
    }
    if (token.startsWith('-') && token.length > 1) {
      throw new CliError('INVALID_ARGUMENT', `未知参数 ${token}`, { flag: token, nextStep: '运行 wmind --help 查看可用参数' });
    }
    positional.push(token);
  }

  const parts = positional[0] === 'help' ? positional.slice(1) : positional;
  if (positional[0] === 'help') help = true;

  if (help || version) {
    if (!isCommandPrefix(parts)) {
      throw new CliError('INVALID_ARGUMENT', `未知命令：${positional.join(' ')}`, { command: positional });
    }
    return { path: parts, library: options.library ?? null, json: !!flags.json, verbose: !!flags.verbose, help, version, options, flags };
  }

  const spec = specFor(parts);
  if (!spec) {
    throw new CliError('INVALID_ARGUMENT', parts.length ? `未知命令：${positional.join(' ')}` : '缺少命令', {
      command: positional,
      nextStep: '运行 wmind --help 查看命令',
    });
  }

  for (const key of Object.keys(options)) {
    if (key === 'library' || spec.required.includes(key)) continue;
    throw new CliError('INVALID_ARGUMENT', `命令 ${spec.path.join(' ')} 不接受参数 --${key}`, { flag: key, command: spec.path });
  }
  for (const key of Object.keys(flags)) {
    if (key === 'json' || key === 'verbose' || spec.flags.includes(key)) continue;
    throw new CliError('INVALID_ARGUMENT', `命令 ${spec.path.join(' ')} 不接受参数 --${key}`, { flag: key, command: spec.path });
  }
  for (const key of spec.required) {
    const value = options[key];
    if (value === undefined) {
      throw new CliError('INVALID_ARGUMENT', `命令 ${spec.path.join(' ')} 缺少参数 --${key}`, { flag: key, command: spec.path });
    }
    if (!value.trim()) throw new CliError('INVALID_ARGUMENT', `参数 --${key} 不能为空`, { flag: key });
  }

  const library = options.library;
  if (library === undefined) {
    throw new CliError('INVALID_ARGUMENT', '缺少 --library <绝对库路径>', {
      flag: 'library',
      nextStep: '每次调用都要显式传入库根目录的绝对路径',
    });
  }
  if (!library.trim() || !path.isAbsolute(library)) {
    throw new CliError('INVALID_ARGUMENT', `--library 必须是绝对路径：${library}`, { flag: 'library', library });
  }

  return { path: spec.path, library, json: !!flags.json, verbose: !!flags.verbose, help: false, version: false, options, flags };
}
