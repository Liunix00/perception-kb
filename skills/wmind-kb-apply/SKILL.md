---
name: wmind-kb-apply
description: |
  把通过复核的课题做成 WMIND 批次文件，用命令行校验、预览，并按授权应用或查询回执。
  Use this skill when 用户说「把已通过复核的课题做成 WMIND 预览」「将这批已授权内容应用到测试库」，
  或需要生成 batch.json 并核对落点与回执。
  Do not use for 内容尚未通过复核（退回 wmind-review）、手写库内 JSON 或直接改 map.json / nodes / catalog、
  恢复回收站内容或做永久删除。
---

# WMIND KB Apply

命令行是唯一改正式数据的入口。库的真实 ID、清单维护、路径合法性、体检、应用历史与并发处理都由命令行负责。

## Inputs to collect

- 已审稿件：运行目录里的 `00-导读与结论.md`、每份资料的五段 AI 摘要、要导入的原文文件。
- `trace.md`：父节点 ID、拟新增节点、关系方向与依据。
- `task.json`：`taskId`、`publishPolicy`（模式、授权库路径与库 ID）、运行参数。
- 命令行入口路径；先跑 `--version` 与 `--help` 确认契约版本与实际参数。

批次字段、操作、错误码与恢复入口见 `references/batch-contract.md`。

## Procedure

1. 跑 `--version` 与 `--help`，确认契约版本与参数。版本与预期不一致就停下报告，不要按印象拼参数。
2. 跑 `status`，核对实际库根、`libraryId`、`rootNodeId`、`revision`、`readOnly`、`writeReady` 与 `problems`，把基线记进 `result.md`。写入必须具备 `writeReady`。
3. 用 `search` 与 `topic get` 确认目标主题处于活动状态，先读返回的 `brief` 与开放问题，确认没有重复登记。
4. 生成 `batch.json`：顶层 `schemaVersion`、`batchId`、`libraryId`、`baseRevision`、`taskId`、`operations`。`libraryId` 与 `baseRevision` 一律取自本轮 `status`；新实体用批内 `ref`，指针写成 `{id:...}` 或 `{ref:...}` 二选一；资料源路径相对批次文件所在目录。
5. 跑 `batch validate`，按 `diagnostics` 定位到操作或字段再修。失败不会产生任何业务写入。
6. 跑 `batch preview`，逐项核对新增或复用的节点、加入的资料、外部链接、关联边、目标库与警告。
7. 回填导读：从预览返回的 `refs` 取真实资料 ID，写进 `00-导读与结论.md` 的来源清单，然后**重新预览**取得新令牌。回填后确认导读里不再留有 `{{IDS}}` 之类的占位，带着占位应用会把占位原样写进库。跳过回填会得到 `guide-needs-update` 警告，之后 `topic get` 的 `brief.needsUpdate` 为真。
8. `preview-only` 模式到预览成功即完成，交付预览摘要，不写库。
9. `apply` 模式：只有授权的库路径、库 ID、允许的结构与预览内容都匹配时才执行 `batch apply`；执行前确认该库的桌面端已关闭。
10. 应用后用 `batch get`、`topic get` 与 `status` 回读落点与健康状态，保存回执。
11. 写 `result.md`：预览范围、实际状态、操作 ID、回读核对、耗时与人审待办；未提交 Git 时提交号留空。

## Output contract

- 已校验的 `batch.json`、预览摘要（新增或复用的节点、资料、外链、关联边、目标库、警告）、发布状态、筛选出的节点与资料 ID、警告或阻塞原因。
- 应用后：回执或命令行返回的批次记录、核对过程、Git 提交号（如有）。
- 运行记录全部在库外；不手写 `map.json`、`nodes/`、`catalog.json`、`trash/` 或 `.local/`。
- 同一次发布沿用同一 `batchId` 与同一批次内容重试。

## Failure handling

- 命令行缺失或契约版本不符：保留已审稿与批次草稿待接手，报告缺什么。
- 发布权限不明，或库路径与库 ID 与授权不符：停在预览，报告缺哪一项。
- 导读里还留着资料 ID 占位：先回填再预览，不要带着占位应用。
- 预览过期或库被改动：重新读取、检查草稿冲突，再重新预览。
- 超时或结果不明：先 `batch get` 查同一批次；有回执就复用，避免多次入库。
- 写入被占用（`BUSY`）：确认桌面端已关闭该库后重试。
- 需要撤回已应用批次：先核对目标与授权，再执行 `batch undo`。

## Examples

输入：复核通过的「焦距随标定照片批次变化」课题，父节点是库内已有的 Calibration 主分支。

输出：一个 `topic.create` 建新主题、一份 `00-导读与结论.md` 与两篇经核对的原文 `resource.addFile`；只有库中确有活动目标且证据支持时才加 `link.add`；预览通过后按授权应用，回读确认资料与关系。

## Windows (win32) platform notes

```powershell
$env:Path = 'C:\Program Files\nodejs;' + $env:Path   # 仅当 node 不在 PATH
$cli = '<命令行入口>'
$kb  = '<目标库绝对路径>'
$batch = '<运行目录>\batch.json'

& $cli status --library $kb --json
$pv = & $cli batch preview --file $batch --library $kb --json | ConvertFrom-Json
$pv.data.previewToken
& $cli batch apply --file $batch --preview-token $pv.data.previewToken --library $kb --json
& $cli batch get --id '<batchId>' --library $kb --json
```

自动化一律加 `--json`；标准输出是一个 UTF-8 JSON 对象，失败时退出码非 0。路径含中文或空格整体加引号。应用前关闭该库的桌面端。
