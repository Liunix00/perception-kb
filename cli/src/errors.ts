// 对外错误码、退出码与诊断条目。机器解析以 code 和字段为准，message 只给人看。

export type ErrorCode =
  | 'INVALID_ARGUMENT'
  | 'LIBRARY_NOT_FOUND'
  | 'LIBRARY_UNSUPPORTED'
  | 'LIBRARY_UNHEALTHY'
  | 'RECOVERY_REQUIRED'
  | 'INVALID_BATCH'
  | 'BASE_REVISION_CONFLICT'
  | 'PREVIEW_MISMATCH'
  | 'BATCH_ID_CONFLICT'
  | 'BATCH_NOT_FOUND'
  | 'BUSY'
  | 'UNDO_CONFLICT'
  | 'IO_ERROR'
  | 'INTERNAL_ERROR';

/** 失败时的进程退出码。成功恒为 0。 */
export const EXIT_CODES: Record<ErrorCode, number> = {
  INVALID_ARGUMENT: 2,
  LIBRARY_NOT_FOUND: 3,
  LIBRARY_UNSUPPORTED: 4,
  LIBRARY_UNHEALTHY: 5,
  RECOVERY_REQUIRED: 6,
  INVALID_BATCH: 7,
  BASE_REVISION_CONFLICT: 8,
  PREVIEW_MISMATCH: 9,
  BATCH_ID_CONFLICT: 10,
  BATCH_NOT_FOUND: 11,
  BUSY: 12,
  UNDO_CONFLICT: 13,
  IO_ERROR: 14,
  INTERNAL_ERROR: 70,
};

/** 多条诊断并存时，按这个顺序挑出作为 error.code 的主错误码。 */
const PRIORITY: ErrorCode[] = [
  'BUSY',
  'RECOVERY_REQUIRED',
  'LIBRARY_UNSUPPORTED',
  'LIBRARY_UNHEALTHY',
  'BASE_REVISION_CONFLICT',
  'PREVIEW_MISMATCH',
  'BATCH_ID_CONFLICT',
  'INVALID_BATCH',
  'IO_ERROR',
];

export function primaryCode(codes: readonly ErrorCode[]): ErrorCode {
  for (const code of PRIORITY) if (codes.includes(code)) return code;
  return codes[0] ?? 'INTERNAL_ERROR';
}

/** 定位到操作序号或字段的一条诊断。 */
export interface Diagnostic {
  severity: 'error' | 'warning' | 'info';
  code: string;
  message: string;
  /** 批次内的操作序号（从 0 开始）。 */
  opIndex?: number;
  op?: string;
  ref?: string;
  /** 出问题的字段或字段路径，如 operations[2].aiSummary。 */
  field?: string;
  /** 涉及的库内或批次内路径。 */
  path?: string;
  /** 建议的下一步。 */
  nextStep?: string;
  [key: string]: unknown;
}

export class CliError extends Error {
  readonly code: ErrorCode;
  readonly details: Record<string, unknown>;

  constructor(code: ErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.name = 'CliError';
    this.code = code;
    this.details = details;
  }
}

/** 把一组错误级诊断合成一个对外错误。 */
export function errorFromDiagnostics(
  diagnostics: readonly Diagnostic[],
  warnings: readonly Diagnostic[],
  extra: Record<string, unknown> = {},
): CliError {
  const errors = diagnostics.filter((d) => d.severity === 'error');
  const codes = errors.map((d) => d.code as ErrorCode);
  const code = primaryCode(codes);
  const first = errors.find((d) => d.code === code) ?? errors[0];
  const message = first
    ? errors.length > 1
      ? `${first.message}（共 ${errors.length} 处问题）`
      : first.message
    : '批次校验未通过';
  return new CliError(code, message, { ...extra, diagnostics: [...errors, ...warnings] });
}
