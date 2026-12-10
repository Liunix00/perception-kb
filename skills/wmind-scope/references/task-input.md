# 统一课题输入

六个 Skill 共用同一套输入术语。`wmind-scope` 在启动时把缺失项一次补齐并冻结；后续 Skill 直接读冻结后的 `task.json`，不再向用户重问已提供的信息。

## 字段

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `taskId` | 是 | 人指定的稳定课题 ID，重跑沿用；与知识库节点 ID 无关 |
| `direction` | 否 | 方向名称，只说明上下文 |
| `parent` | 是 | `{"id":"n-..."}` 或 `{"title":"...","ancestorPath":[...]}` |
| `question` | 是 | 一条具体岗位问题 |
| `audience` | 是 | 目标读者与已知基础 |
| `targetDepth` | 是 | `know` / `use` / `diagnose` / `derive` |
| `scope` | 是 | 覆盖哪些子问题、到哪一步为止、允许的资料类型 |
| `deliverables` | 是 | 预期材料清单 |
| `acceptance` | 是 | 可判断的验收点，建议内容质量、证据质量、工程判断各至少一条 |
| `budget` | 是 | `maxMinutes`、`maxPrimarySources`、`maxHops`、`maxNewTopics` |
| `publishPolicy` | 是 | `{"mode":"preview-only"}` 或 `{"mode":"apply","libraryPath":"...","libraryId":"..."}` |
| `runParams` | 否 | `libraryPath`、`libraryId`、`workDir`、`cliEntry`、`cliContractVersion`、可用工具、初始资料 |

## 缺失处理

- 影响交付的必填项缺失：集中一次提问补齐，或停在「等待输入」。
- 不影响交付的项：填默认值并在计划里写明是默认值。
- `parent` 有歧义：列候选与路径，标阻塞。
- `publishPolicy` 缺失：按 `preview-only` 处理。
- 库路径或库 ID 缺失：只读研究可以先完成，应用继续等待。

## 预算默认值（可改）

`maxMinutes=50`、`maxPrimarySources=5`、`maxHops=2`、`maxNewTopics=2`；其中复核、预览与回读预留约 15 分钟。跳数从核心问题或明确找到的原主题起算。

## 样例

换题只换这份输入，Skill 不变：

```json
{
  "taskId": "ROS-001",
  "direction": "ROS",
  "parent": { "title": "ROS 软件通信", "ancestorPath": ["感知工程师面试"] },
  "question": "相机和 IMU 各自有数据，为什么机器人一动融合就错位，怎样区分时间偏差和外参偏差？",
  "audience": "会基础矩阵与 Python 的感知工程岗位候选人",
  "targetDepth": "diagnose",
  "scope": "只讲时间同步与外参两类原因并给可执行的判别实验；求解器实现与数据集另列候选。",
  "deliverables": ["导读与结论（七节）", "原文文件与五段 AI 摘要", "可预览的批次与运行报告"],
  "budget": { "maxMinutes": 50, "maxPrimarySources": 5, "maxHops": 2, "maxNewTopics": 2 },
  "acceptance": ["原始证据可定位", "能区分两类原因", "有判别性实验", "发布后可核对导图与资料"],
  "publishPolicy": { "mode": "preview-only" }
}
```

`parent` 换成 `{"id":"真实节点ID"}` 可直接定位；授权写入时把 `mode` 改为 `apply` 并补 `libraryPath` 与 `libraryId`。任务定义与机器上的绝对路径独立保存，便于把同一题移到另一台电脑或另一份测试库。
