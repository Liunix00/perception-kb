# 感知工程师面试知识库（PerceptionKB）

一个 Windows / macOS 通用的桌面应用：把一个问题、理解它需要的概念，以及支撑回答的论文、代码和案例放在一起，用思维导图组织，用 Git 交接。

数据全部是本地的开放文件（UTF-8 的 JSON 与 Markdown），应用只是读写它们。

## 功能（首版）

- **本地思维导图**：两类主题——资料主题（有真实目录）和纯文字主题。新建、重命名、改别名、折叠。
- **资料清单与人工摘要**：把文件拖进主题即可登记；工程目录只占一行，可展开看文件树。摘要和备注由人写，替换文件后会提示复核。
- **分支拖动**：拖到主题上吸附为子主题，拖到主题上沿出现插入线调整同级顺序，拖到空白处成为自由分支。拖向自己的后代或按 Esc 取消都不改变任何状态。
- **主题聚焦**：以任一主题为中心看它的子树，可逐级上一级或回到总览。
- **回收站**：可浏览、可搜索；把回收块拖回画布取回，可挂到任意主题下。永久删除前会检查引用，仍被引用的原文会被阻止。
- **撤销与重做**：按文件记录改动前后的内容，逐个文件还原。
- **Git 交接**：库内路径都是 `/` 分隔的相对路径，节点 ID 长期不变，改显示名不改目录名；本机内容（撤销历史、视图状态、缓存）放在 `.local/`，不随库交接。

AI 摘要与多人实时合写留待后续版本。

## 运行与开发

需要 Node.js 22.12 或更新（开发时用的是 26.15.0）。仓库自带的 `.npmrc` 指向国内镜像，在海外可删除该文件。

| 命令 | 作用 |
| --- | --- |
| `npm install` | 安装依赖 |
| `npm run dev` | 开发模式：Vite 开发服务器 + Electron，改代码即时生效 |
| `npm run build` | 构建主进程与界面到 `dist/` |
| `npm start` | 构建后直接运行 |
| `npm run typecheck` | TypeScript 类型检查 |
| `npm test` | 单元测试 |
| `npm run test:e2e` | 构建后跑端到端验收 A01–A18 |
| `npm run icons` | 由 `build/icon.svg` 重新生成应用图标 |
| `npm run dist:mac` / `dist:win` / `dist` | 一键打包（见下） |

## 测试

- **单元测试**（`tests/unit/`，54 项）：核心引擎、资料处理、异常恢复、布局与界面模型、平台相关逻辑。
- **端到端验收**（`tests/e2e/`，A01–A18 共 18 个场景）：用 Playwright 拉起真实应用，同时断言界面与磁盘。原生对话框在主进程里替换为预设结果，其余流程走真实代码。

  ```bash
  node tests/e2e/run.mjs            # 全部场景，约 40 秒
  node tests/e2e/run.mjs A07 A15    # 只跑指定场景
  KB_PACKAGED_APP=/path/to/PerceptionKB.app/Contents/MacOS/PerceptionKB node tests/e2e/run.mjs   # 测打包产物
  ```

## 打包

配置在 `electron-builder.yml`，产物在 `release/`（不入库）。打包由 `scripts/pack.mjs` 一步完成：`build/icon.svg` 有改动就重新生成图标 → 构建 `dist/` → electron-builder → 列出产物。

| 平台 | 产物 | 说明 |
| --- | --- | --- |
| macOS | `PerceptionKB-<版本>-arm64.dmg`、`PerceptionKB-<版本>-x64.dmg` | Apple Silicon 与 Intel 各一个 |
| Windows | `PerceptionKB-<版本>-x64-setup.exe`（安装程序）、`PerceptionKB-<版本>-x64-portable.exe`（免安装） | x64 |

| 命令 | 作用 |
| --- | --- |
| `npm run dist` | 两个平台 |
| `npm run dist:mac` | 只打 macOS |
| `npm run dist:win` | 只打 Windows |
| `./pack.sh [mac\|win] [--clean]` | 同上（macOS / Linux）。本机没有全局 Node 时自动用项目自带的便携 Node |

加 `--clean` 会在打包前清空 `release/`。版本号在 `package.json` 的 `version`。两个平台分两次 electron-builder 依次进行（macOS → Windows），长步骤每 5 分钟提示一次进度；只改了界面或主进程代码时不需要别的操作，脚本会先重新构建 `dist/`。

- 运行时不依赖 `node_modules`：主进程与界面都已打包进 `dist/`，包里只有 `dist/` 与 `package.json`。
- **签名**：没有配置证书时，macOS 上由 `scripts/after-pack.cjs` 做临时（ad-hoc）签名，可在本机直接运行；Windows 产物未签名，SmartScreen 可能提示未知发布者。对外分发需要在构建时提供证书（`CSC_LINK` / `CSC_NAME`），并把 `package.json` 里的 `author` 改成实际作者或组织（目前填的是项目名）。
- Windows 目标可以在 macOS 或 Linux 上构建，不需要 wine。

## 知识库的目录

| 路径 | 内容 |
| --- | --- |
| `map.json` | 库入口：格式版本、库 ID、总根节点 ID |
| `schema/` | 节点、资料清单、回收清单、库入口的 JSON Schema |
| `nodes/<节点ID>.json` | 每个主题一份记录；上级在子节点的 `placement.parentId` 里 |
| `topics/<节点ID>__<短标题>/` | 资料主题的真实目录，与导图层级无关；内含 `catalog.json` 和资料本体 |
| `trash/<回收编号>/manifest.json` | 每次移入回收站的分支一份清单 |
| `.local/` | 本机内容，不随库交接 |

## 设计取舍

- **界面框架**：Electron 45 + React 19 + TypeScript + zustand；主进程与 preload 用 esbuild 打包，界面用 Vite 构建，pdf.js 负责 PDF 预览。
- **回收**：逻辑归档——文件留在原位，回收站只放清单。永久删除才会清除 `topics/` 下的目录，库外文件不动。
- **撤销**：文件级的改动前后内容还原。撤销“新建”时，如果目录里已经有后来加入的资料，改为移入回收站并给出提示。
- **目录重新定位**：目录被外部改名时按 ID 前缀自动关联；同 ID 的目录有多个时，当前目录还在就只提示，原目录不在了就暂停该主题的写入，直到人工选择。

## 已知限制

- Windows 产物没有在真实的 Windows 上运行过。已完成的是：构建成功、可执行文件里的图标与版本信息校验、打包内容核对，以及跨平台代码路径的审查和单元测试。
- 没有签名与公证（见“打包”）。
- AI 摘要、多人实时合写不在首版范围内。

## 源码结构

| 路径 | 内容 |
| --- | --- |
| `electron/core/` | 知识库引擎：读写、目录核对、资料清单、回收站、撤销、日志 |
| `electron/` | 主进程、IPC、预览协议、最近打开的库 |
| `src/` | 界面：导图画布、拖动、资料面板、回收站、搜索、体检、对话框 |
| `scripts/` | 构建、开发、测试、图标生成、一键打包、打包钩子 |
| `tests/` | 单元测试与端到端验收 |
| `build/` | 图标源文件 `icon.svg`、它的指纹 `icon.svg.sha256`，以及生成的 `icon.png`、`icon.icns`、`icon.ico` |
| `docs/` | 产品设计文档 `design.md` |

## 许可

`package.json` 中标注为 MIT，`author` 暂填为项目名。对外发布前请补充 `LICENSE` 文件，并把 `author` 改成实际作者或组织。
