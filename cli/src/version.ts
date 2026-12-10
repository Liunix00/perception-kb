// 命令行入口的版本与对外契约版本。契约版本独立于磁盘库格式版本（FORMAT_VERSION）。

export const CLI_NAME = 'wmind';

/** 命令行入口版本，与 package.json 的 version 保持一致。 */
export const CLI_VERSION = '0.1.0';

/** 对外命令契约版本：命令、参数、输出字段或错误码出现不兼容变化时递增。 */
export const CLI_CONTRACT_VERSION = 1;

/** 写入批次 batch.json 的结构版本。 */
export const BATCH_SCHEMA_VERSION = 1;

/** 预览令牌前缀；令牌算法变化时递增。 */
export const PREVIEW_TOKEN_PREFIX = 'wmind-pv1.';
