#!/bin/sh
# 一键打包（macOS / Linux）。
#
# 用法：
#   ./pack.sh              两个平台
#   ./pack.sh mac          只打 macOS
#   ./pack.sh win          只打 Windows
#   ./pack.sh --clean      打包前清空 release/
#
# 本机没有全局 Node 时，自动使用项目自带的便携 Node（.toolchain/node，不入库）。
# Windows 上请直接用 npm run dist。
set -e
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1 && [ -x ".toolchain/node/bin/node" ]; then
  PATH="$(pwd)/.toolchain/node/bin:$PATH"
  export PATH
fi

if ! command -v node >/dev/null 2>&1; then
  echo "没有找到 Node.js：请先安装 Node 22.12 或更新版本。" >&2
  exit 1
fi

exec node scripts/pack.mjs "$@"
