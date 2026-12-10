# 批次合同与命令行接口

实际参数与响应字段以命令行 `--help` 与本轮 `status` 返回为准；本文是常用部分。

## 命令

| 命令 | 作用 | 写库 |
| --- | --- | --- |
| `status` | 库状态、体检问题、可写性 | 否 |
| `search --query <词> [--include-trash]` | 搜主题与资料 | 否 |
| `topic get --id <ID>` | 单个主题、资料清单、导读 | 否 |
| `batch validate --file <批次>` | 校验批次 | 否 |
| `batch preview --file <批次>` | 生成写入计划与预览令牌 | 否 |
| `batch apply --file <批次> --preview-token <令牌>` | 整批写入 | 是 |
| `batch get --id <批次>` | 查回执与已知状态 | 否 |
| `batch undo --id <批次>` | 整批撤销 | 是 |

每次调用都要显式写 `--library <绝对库路径>`；自动化加 `--json`。

## 批次 v1 顶层

| 字段 | 说明 |
| --- | --- |
| `schemaVersion` | 固定为 `1` |
| `batchId` | 本次发布的稳定 ID；同一次发布重试沿用同一个 |
| `libraryId` | 来自 `status` |
| `baseRevision` | 来自 `status` 的当前 `revision` |
| `taskId` | 课题 ID |
| `operations` | 操作数组 |

## 操作

| 操作 | 必填字段 | 说明 |
| --- | --- | --- |
| `topic.create` | `ref`、`parent`、`title`、`storageType`（`folder` / `text`）、`kind` | 可选 `aliases` |
| `resource.addFile` | `ref`、`topic`、`sourcePath`、`title` | `aiSummary` 必填（导读豁免）；可选 `source` |
| `resource.addExternal` | `ref`、`topic`、`url`、`title`、`aiSummary` | 只登记 HTTP(S) 外链，不下载；可选 `source` |

`source` 只接受这五个子字段：`url`、`locator`、`authors`、`version`（字符串）与 `year`（整数）。写别的子字段（例如访问日期）会被判 `INVALID_BATCH`；访问日期写进导读的「来源清单」。
| `link.add` | `from`、`to`、`type` | 可选 `evidence`、`locator`、`note` |

指针：`{"id":"已有ID"}` 或 `{"ref":"批内别名"}`，二选一。批内新建的对象用 `ref`。

关系类型：`requires`（先修）、`uses`（使用）、`improvesOn`（改进）、`appliedIn`（应用于）、`related`（相关）；方向从来源主题指向目标主题。

## 内容要求

- 每条入库资料必须带五段 `aiSummary`（顺序与标题固定，总长不超过 300 字，每段不超过两句，【能回答什么】列 2–3 点）；`00-导读与结论.md` 豁免。300 字按整段 `aiSummary` 的字符数计，包含五个【】标签本身以及其中的换行。
- 每个资料主题必须恰好一份 `00-导读与结论.md`，标题「导读与结论」，七节齐全。
- 批次不得携带 `humanSummary`、「本人已核对」或「亲自复现」标记；这些由人据实填写。
- 源文件必须在批次目录内；`sourcePath` 相对批次文件所在目录解析；库内文件不能导入。

## 导读覆盖的两步流程

1. 第一次预览按草稿内容生成令牌，从 `refs` 取真实资料 ID。
2. 把真实 ID 补进 `00-导读与结论.md`（通常在「来源清单」），重新预览取得新令牌，再应用。

导读必须逐字包含该主题下每份资料的 ID；未覆盖时预览给 `guide-needs-update` 警告，`topic get` 的 `brief.needsUpdate` 为真。

## 预览令牌绑定

库根、库 ID、修订、目录现状、批次内容、源文件指纹与写入计划。库被改动、批次内容变化或源文件变化后，旧令牌会被拒。

## 错误码

| 码 | 退出码 | 含义 |
| --- | --- | --- |
| `INVALID_ARGUMENT` | 2 | 参数或命令不对 |
| `LIBRARY_NOT_FOUND` | 3 | 目录不存在或不是知识库 |
| `LIBRARY_UNSUPPORTED` | 4 | 库格式版本高于命令行支持的版本 |
| `LIBRARY_UNHEALTHY` | 5 | 严重体检问题、只读或元数据待修补 |
| `RECOVERY_REQUIRED` | 6 | 有未确认完成的操作，需要先恢复 |
| `INVALID_BATCH` | 7 | 批次结构、目标、批内依赖或源文件不合格 |
| `BASE_REVISION_CONFLICT` | 8 | 批次基线或库修订与预期不一致 |
| `PREVIEW_MISMATCH` | 9 | 预览令牌与当前实际状态不一致 |
| `BATCH_ID_CONFLICT` | 10 | 批次 ID 已被另一份内容使用，或该批次已撤销 |
| `BATCH_NOT_FOUND` | 11 | 没有这个批次的回执 |
| `BUSY` | 12 | 库正被另一个写入占用 |
| `UNDO_CONFLICT` | 13 | 批次当前不可撤销，或值与文件已被改动 |
| `IO_ERROR` | 14 | 读写失败 |
| `INTERNAL_ERROR` | 70 | 未预期的内部错误 |

## 恢复与重试

- 命令行不推进恢复。写入被中断后，`status` 会显示 `writeReady: false` 与阻塞原因 `pending-transaction`，`batch get` 给出 `effectiveStatus: "pending"` 与 `diagnosis.code: "interrupted"`；用桌面端打开该库完成恢复，再跑 `batch get` 看 `recovered-forward` 或 `recovered-backward`。
- 重发同一 `batchId` 与同一内容：返回同一份回执，不重复写入。
- 同一 `batchId` 换内容：`BATCH_ID_CONFLICT`。
- 已撤销的批次不能靠重试复活；再次发布要换新的 `batchId` 并重新预览。
- 写入锁在库内 `.local/cli-lock`；首版要求目标库的桌面端处于关闭状态。

## 最小示例

```json
{
  "schemaVersion": 1,
  "batchId": "demo-minimal-001",
  "libraryId": "<来自 status>",
  "baseRevision": "<来自 status>",
  "taskId": "demo",
  "operations": [
    {
      "op": "topic.create",
      "ref": "demo-topic",
      "parent": { "id": "<父节点ID>" },
      "title": "最小示例主题",
      "storageType": "folder",
      "kind": "问题"
    },
    {
      "op": "resource.addFile",
      "ref": "guide",
      "topic": { "ref": "demo-topic" },
      "sourcePath": "drafts/00-导读与结论.md",
      "title": "导读与结论"
    },
    {
      "op": "link.add",
      "from": { "ref": "demo-topic" },
      "to": { "id": "<已有概念主题ID>" },
      "type": "requires",
      "note": "最小示例：关联可以不带依据。"
    }
  ]
}
```

## 回执字段

`batchId`、`batchHash`、`taskId`、`libraryId`、`libraryRoot`、`status`（`pending` / `applied` / `undone`）、`operationId`、`refs`、`baseRevision`、`revision`、`planHash`、`createdAt`、`appliedAt`、`undoneAt`、`copies`、`createdDirs`。回执文件在 `<库>/.local/batches/` 下，属本机内容，不进 Git。
