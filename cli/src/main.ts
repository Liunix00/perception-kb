// 命令行入口：解析参数、分发命令、统一输出与退出码。

import { parseArgs } from './args';
import { readBatchFile } from './batch-parse';
import { runBatchApply, runBatchGet, runBatchPreview, runBatchUndo, runBatchValidate } from './commands-batch';
import { runSearch, runStatus, runTopicGet, type CommandResult } from './commands-read';
import { CliError, type Diagnostic } from './errors';
import { helpData, helpText, versionData, versionText } from './help';
import { openLibrary, openLibraryAt, resolveLibraryRoot } from './library';
import { debug, writeFailure, writeHuman, writePlain, writeResult, type OutputMode } from './output';
import { acquireLock, releaseLock } from './receipts';

function emit(result: CommandResult, mode: OutputMode): void {
  writeResult(result.data, mode);
  writeHuman(result.human, mode);
}

function errorHuman(err: CliError): string[] {
  const lines = [`错误 ${err.code}：${err.message}`];
  const next = err.details?.nextStep;
  if (typeof next === 'string') lines.push('下一步：' + next);
  const diags = err.details?.diagnostics;
  if (Array.isArray(diags)) {
    for (const d of diags.slice(0, 12) as Diagnostic[]) {
      const where =
        d.opIndex !== undefined
          ? `操作 ${d.opIndex}${d.op ? ' ' + d.op : ''}${d.field ? ' · ' + d.field : ''}`
          : (d.field ?? '');
      lines.push(`  ${d.severity === 'error' ? '✖' : '⚠'} ${where ? '[' + where + '] ' : ''}${d.message}`);
    }
    if (diags.length > 12) lines.push(`  …另有 ${diags.length - 12} 条`);
  }
  return lines;
}

export function main(argv: string[]): number {
  let mode: OutputMode = { json: false, verbose: false };
  try {
    const args = parseArgs(argv);
    mode = { json: args.json, verbose: args.verbose };
    if (args.version) {
      writePlain(versionText(), versionData(), mode);
      return 0;
    }
    if (args.help) {
      writePlain(helpText(args.path), helpData(args.path), mode);
      return 0;
    }

    const library = args.library as string;
    const command = args.path.join(' ');
    debug('命令：' + command, mode);

    switch (command) {
      case 'status':
        emit(runStatus(openLibrary(library)), mode);
        return 0;
      case 'search':
        emit(runSearch(openLibrary(library), args.options.query, !!args.flags['include-trash']), mode);
        return 0;
      case 'topic get':
        emit(runTopicGet(openLibrary(library), args.options.id), mode);
        return 0;
      case 'batch validate': {
        const parsed = readBatchFile(args.options.file);
        emit(runBatchValidate(openLibrary(library), parsed), mode);
        return 0;
      }
      case 'batch preview': {
        const parsed = readBatchFile(args.options.file);
        emit(runBatchPreview(openLibrary(library), parsed), mode);
        return 0;
      }
      case 'batch get':
        emit(runBatchGet(openLibrary(library), args.options.id), mode);
        return 0;
      case 'batch apply': {
        const parsed = readBatchFile(args.options.file);
        const root = resolveLibraryRoot(library);
        const lock = acquireLock(root, 'batch apply');
        try {
          const opened = openLibraryAt(root);
          emit(runBatchApply(opened, parsed, args.options['preview-token']), mode);
        } finally {
          releaseLock(lock);
        }
        return 0;
      }
      case 'batch undo': {
        const root = resolveLibraryRoot(library);
        const lock = acquireLock(root, 'batch undo');
        try {
          const opened = openLibraryAt(root);
          emit(runBatchUndo(opened, args.options.id), mode);
        } finally {
          releaseLock(lock);
        }
        return 0;
      }
      default:
        throw new CliError('INVALID_ARGUMENT', `未知命令：${command}`, { command });
    }
  } catch (err) {
    if (err instanceof CliError) {
      writeHuman(errorHuman(err), mode);
      return writeFailure(err, mode);
    }
    const wrapped = new CliError('INTERNAL_ERROR', `内部错误：${(err as Error).message}`, {
      ...(mode.verbose ? { stack: (err as Error).stack ?? null } : {}),
    });
    writeHuman(errorHuman(wrapped), mode);
    return writeFailure(wrapped, mode);
  }
}

process.exitCode = main(process.argv.slice(2));
