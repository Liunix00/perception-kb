---
name: wmind-trace
description: |
  在已有知识库里定位应挂的分支、沿知识关系向前向后追溯，并判断复用现有节点还是新增节点。
  Use this skill when 用户说「在库中定位应挂的分支」「沿已有知识关系查前因后果」「判断复用还是新建」，
  或需要确认父节点 ID、候选关系与证据编号。
  Do not use for 找原文出处与核对数据（用 wmind-evidence）、正式写入或预览批次（用 wmind-kb-apply）、
  恢复回收站内容或做永久删除。
---

# WMIND Trace

## Inputs to collect

- `task.json`：`parent`、`question`、`scope`、`budget`（`maxHops`、`maxNewTopics` 剩余）。
- 目标库绝对路径与库 ID、命令行入口与契约版本。
- 已有 `trace.md`（续跑时先读）。
- `evidence.md` 里的 `claimId`，用于给关系写依据。

## Procedure

1. 先跑 `status`，确认库 ID、根节点、revision、可写性与体检问题，记进 `trace.md` 头部。原因：后面所有 ID 与 revision 都以这次读取为基线。
2. 用 `search --query` 按稳定 ID、标题、中英文别名和祖先链找候选；需要确认回收状态时加 `--include-trash`。原因：默认搜索不含回收站，而回收节点不能作为挂接目标。
3. 对候选逐个 `topic get --id`，先读返回的 `brief` 与开放问题，只有需要核对细节时才打开原文。原因：原文很贵，导读与开放问题通常足够判断复用。
4. 确认活动状态与层级路径，记录父节点 ID、路径、资料清单与已有关联。
5. 沿关系追溯：上游看先修与原始工作，下游看继承、改进、实际应用或新失效。每多走一步写明理由，并计入 `maxHops`。
6. 逐条给出建议：只补现有主题的资料、引用已有节点、提出新增节点，或记录待查。对相似条目写清复用理由。
7. 提议关系时只用命令行支持的关系类型，方向从来源主题指向目标主题：

   | 类型 | 含义 |
   | --- | --- |
   | `requires` | 先修 |
   | `uses` | 使用 |
   | `improvesOn` | 改进 |
   | `appliedIn` | 应用于 |
   | `related` | 相关 |

   依据写 `evidence.md` 的 `claimId` 或库内资料 ID。原因：方向写反会让导图与后续查询都错。
8. 达到深度、跳数或新节点上限时保存候选，不继续扩。
9. 把结果写进 `trace.md`（可并入任务记录）：父节点 ID 与路径、对应库版本、可复用节点或资料 ID、待补内容、提议新增及其独立学习价值、关系方向与证据 ID、阻塞项。

## Output contract

- `trace.md`：已确认的父节点 ID 与路径、对应库 revision、可复用节点或资料 ID、待补内容、提议新增节点及其独立学习价值、关系方向与证据编号、阻塞或待查项。
- 一句话建议：复用现有节点、补资料、还是新建节点。

## Failure handling

- 别名歧义或多个同名候选：列出候选与路径并标阻塞，不猜。
- 目标只在回收站里：标阻塞；回收内容不由研究流程恢复。
- 关系不明或没有证据：记待查，不写进批次。
- 库不可读或命令行不可用：停下，交付已查到的部分与缺什么。

## Examples

输入：库内已有「相机内参」及其资料，本题研究焦距稳定性。

输出：引用已有「相机内参」节点，只为本题新建一个能承载诊断材料的节点，并提议一条从新节点指向「相机内参」的 `requires` 关系，依据写 `C2`。

## Windows (win32) platform notes

```powershell
$env:Path = 'C:\Program Files\nodejs;' + $env:Path   # 仅当 node 不在 PATH
$cli = '<命令行入口>'
$kb  = '<目标库绝对路径>'
& $cli status --library $kb --json
& $cli search --query '<关键词>' --library $kb --json
& $cli topic get --id '<节点ID>' --library $kb --json
```

自动化一律加 `--json`，标准输出是一个 UTF-8 JSON 对象；路径含中文或空格整体加引号。
