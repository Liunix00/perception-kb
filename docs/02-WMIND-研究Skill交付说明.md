# 02 交付说明：WMIND 研究 Skill

状态：六个 Skill 已写好、lint 全过、源文件已入库；用一个非标定题干（ROS-001）在新会话里走完六个 Skill 的干跑，`batch validate` 与 `batch preview` 通过且零告警，目标库未被改动。

**可见性已确认**：交付时新会话的 `<available_skills>` 里看不到这六个技能（按名字显式加载则全部成功）；2026-12-11 09:04 起运行时自己刷新了技能目录，桌面端未重启，六个已出现在清单里并能按名加载。详见第 2 节。

---

## 1 交付的六个 Skill

| 名字 | 职责 | 正文行数 | lint |
| --- | --- | --- | --- |
| `wmind-scope` | 选题、深度与预算 | 60 | 通过 |
| `wmind-evidence` | 证据检索与核对 | 59 | 通过 |
| `wmind-trace` | 查已有库、沿图追溯、确定新增 | 63 | 通过 |
| `wmind-write` | 写学习材料与提炼见解 | 56 | 通过 |
| `wmind-review` | 独立复核与研究结算 | 50 | 通过 |
| `wmind-kb-apply` | 生成批次并通过命令行发布 | 68 | 通过 |

每个目录的文件：

| Skill | 文件 |
| --- | --- |
| `wmind-scope` | `SKILL.md`、`references/task-input.md`、`references/depth-levels.md`、`scripts/check-task.cjs` |
| `wmind-evidence` | `SKILL.md`、`references/source-rules.md` |
| `wmind-trace` | `SKILL.md` |
| `wmind-write` | `SKILL.md`、`references/write-formats.md` |
| `wmind-review` | `SKILL.md`、`references/review-checklist.md` |
| `wmind-kb-apply` | `SKILL.md`、`references/batch-contract.md` |

正文一律中文；frontmatter 的 `description` 含 `Use this skill when` 与 `Do not use for`，各给两个具体触发短语与相邻边界。

## 2 安装范围与可见性

| 项 | 值 |
| --- | --- |
| 安装位置（项目级） | `G:\MINIMAX\WMIND\.minimax\skills\<name>\SKILL.md` |
| 仓库源（已入库） | `G:\MINIMAX\WMIND\perception-kb\skills\<name>\` |
| 工作区根 | `G:\MINIMAX\WMIND` |
| 用户级目录 | `C:\Users\FreeMan\.minimax\skills\` 目前不存在 |

仓库里的 `skills/` 是源，安装目录是副本；改动后要同步（逐文件复制，不要用 `Copy-Item -Recurse` 覆盖已存在的目录，否则会复制出 `<name>\<name>` 嵌套副本）。两份内容已逐文件哈希比对一致（13 个文件，0 差异）。

### 可见性（已确认可见）

交付当时（2026-12-11 04:26 新建的测试会话）实测：

| 技能 | `<available_skills>` 可见 | 按名显式加载 |
| --- | --- | --- |
| 六个全部 | 不可见 | 全部成功，目录为 `G:/MINIMAX/WMIND/.minimax/skills/<name>/SKILL.md` |

已确认的事实：

- 文件齐备，frontmatter 合规，lint 通过。
- 桌面端主进程启动于 2026-12-10 18:51，技能文件写入于 2026-12-11 04:24–04:25，测试会话创建于 04:26（晚于部署）。
- 内置 `skill-creator` 写明 `<repo>/.minimax/skills/` 是原生工作区技能根；内置 `skill-management` 只提到共享技能目录与 Agent 私有目录。

两种可能当时无法区分：技能清单在桌面端启动时缓存；或运行时没有扫描项目级目录。

**现状（2026-12-11 09:04 复核）**：桌面端主进程仍是 12-10 18:51 启动的那一个，没有重启，但运行时已经自己刷新了技能目录——六个技能现在出现在对话的 `<available_skills>` 里，按名加载 `wmind-scope` 成功，目录为 `G:/MINIMAX/WMIND/.minimax/skills/wmind-scope/SKILL.md`。也就是说问题出在目录缓存的刷新时机，不是项目级目录不被扫描。

如果以后又出现「文件在、清单里没有」：官方文档写明 CLI/TUI 的 `/skills` 面板支持 **Ctrl+R 刷新目录**，桌面端与 CLI 共用同一数据目录；刷新后仍不出现再考虑重启桌面端，最后才改装到 `C:/Users/FreeMan/.minimax/skills/<name>/`（同时删掉项目级副本，保证同名技能只有一个可见版本）。

任何时候都可用：**显式点名**（直接写技能名或 `/wmind-scope` 等），或让会话用 skill 工具按名字加载。显式点名本来就是唯一确定性的加载方式。

## 3 lint 结果

命令：

```powershell
$env:Path = 'C:\Program Files\nodejs;' + $env:Path
node "C:\Users\FreeMan\.minimax\.builtin-skills\skill-creator\scripts\lint-skill.js" "<单个 Skill 的绝对目录>"
```

六个全部 `✓ All checks passed`，无 `[WARN]`、无 `[FAIL]`：frontmatter 闭合、name 与目录同名且为 kebab-case、description 含触发短语、无禁用字段、正文不超过 500 行、无禁用文件、`references/*.md` 链接全部可解析。安装副本也逐个 lint 通过。

## 4 显式调用清单

按顺序显式加载并执行：

```text
/wmind-scope → /wmind-trace → /wmind-evidence → /wmind-trace（定新增与关系）→ /wmind-write → /wmind-review → /wmind-kb-apply
```

证据或文章任一步需要补查时，退回对应 Skill，并沿用同一研究预算。

## 5 相邻请求抽查

由测试会话按 description 判断（未真正执行）：

| 请求 | 判断 |
| --- | --- |
| 「写好这份稿」 | 加载 `wmind-write`；不加载 `wmind-review`（那是写完之后判断能否发布），不加载 `wmind-evidence`（证据已齐） |
| 「给我预览已审稿批次」 | 加载 `wmind-kb-apply`；不加载 `wmind-review`（用户已说明审过），不加载 `wmind-write`（稿子已写完） |

边界提醒：稿里的结论若还没有原文依据，应先退回 `wmind-evidence`；若实际没有 `review.md` 或状态不是 `ready`，应先退回 `wmind-review`；「预览」不含应用，除非另有授权。

## 6 换题干运行：ROS-001（非标定）

课题：相机和 IMU 各自有数据，为什么机器人一动融合就错位，怎样区分时间偏差和外参偏差？目标档位 `diagnose`，`publishPolicy.mode=preview-only`。

运行目录（库外）：`G:\MINIMAX\WMIND\ops\runs\ROS-001\`

| 阶段 | 结果 |
| --- | --- |
| `wmind-scope` | `task.json` 冻结；`check-task.cjs` 退出码 0；4 个子问题均 `diagnose`；30 分钟预算按阶段分配 |
| `wmind-trace` | 基线 `lib-3b11e855`、revision `7edc1d12…`、problems=[]；`search` 唯一命中父节点 `n-d20102a762`（ROS 软件通信）；追溯 1 跳后判定新建 1 个节点、不复用、不加关系 |
| `wmind-evidence` | 2 份原文抓到运行目录并逐页读过（Qin & Shen 2018；Huang、Liu、Wan 2020）；对照表 C1–C10，C1–C7 来源支持、C8/C9 待核实、C10 仅核到摘要 |
| `wmind-write` | `00-导读与结论.md` 七节齐全、49 行、核心结论 7 条；两份五段摘要 286 字与 294 字 |
| `wmind-review` | 独立子代理两轮：首轮 `needs-revision`（F1–F8），改稿后复查 `ready`；人工复核未做 |
| `wmind-kb-apply` | `batch.json` 4 个操作；`batch validate` 最终 `valid=true`、warnings=0、diagnostics=0；`batch preview` `changes=4`、warnings=0；**未执行 apply** |

预览结果：

- refs：`topic-time-extrinsic=n-230ccb28e4`、`guide=r-772847ffcf`、`paper-qin-2018=r-3eb3a96bf5`、`paper-huang-2020=r-f011d5538b`
- summary：topicsCreated=1、filesAdded=3、externalsAdded=0、linksAdded=0、bytesAdded=1778461
- 新主题目录：`topics/n-230ccb28e4__时间偏差与外参偏差判别`

库未被改动：回读 `status` 的 revision 仍为 `7edc1d12…`，counts 不变（topics=10、items=1），`batch get` 返回 `BATCH_NOT_FOUND`。

预算结算：usedMinutes=14、primarySources=2、hops=1、newTopics=1、tokens 与费用未提供。

产物（绝对路径）：

```text
G:\MINIMAX\WMIND\ops\runs\ROS-001\task.json
G:\MINIMAX\WMIND\ops\runs\ROS-001\trace.md
G:\MINIMAX\WMIND\ops\runs\ROS-001\evidence.md
G:\MINIMAX\WMIND\ops\runs\ROS-001\00-导读与结论.md
G:\MINIMAX\WMIND\ops\runs\ROS-001\summaries.md
G:\MINIMAX\WMIND\ops\runs\ROS-001\review.md
G:\MINIMAX\WMIND\ops\runs\ROS-001\batch.json
G:\MINIMAX\WMIND\ops\runs\ROS-001\result.md
G:\MINIMAX\WMIND\ops\runs\ROS-001\Qin-Shen-2018-Online-Temporal-Calibration-for-Monocular-Visual-Inertial-Systems.pdf
G:\MINIMAX\WMIND\ops\runs\ROS-001\Huang-Liu-Wan-2020-Online-Initialization-and-Extrinsic-Spatial-Temporal-Calibration.pdf
```

### 干跑暴露并已修掉的三处

1. `source` 的允许子字段：只接受 `url`、`locator`、`authors`、`version`（字符串）与 `year`（整数）。写 `accessed` 之类会被判 `INVALID_BATCH`；访问日期写进导读的「来源清单」。已补进 `references/batch-contract.md`。
2. `aiSummary` 的 300 字口径：按整段字符数计，含五个【】标签与其中的换行。已补进 `wmind-write` 正文与两份参考。
3. 只读复核子代理不能写文件：`wmind-review` 改为让它把结论返回，由本会话代写 `review.md`。

第一轮反馈还修了两处：五段摘要的职责重叠（`wmind-evidence` 出初稿、`wmind-write` 定稿）；`wmind-kb-apply` 增加「回填后确认导读里不再留有 `{{IDS}}` 占位」的检查。

## 7 通用任务输入与阶段交接

统一输入字段：`taskId`、`direction`、`parent`、`question`、`audience`、`targetDepth`、`scope`、`deliverables`、`acceptance`、`budget`、`publishPolicy`、运行参数。字段细则与一份非标定样例见 `wmind-scope/references/task-input.md`。

阶段产物与下一个使用者：

| 产物 | 最低必含 | 下一个使用者 |
| --- | --- | --- |
| `task.json`（可另起 `plan.md`） | 原题、岗位表达、档位、范围、预算分配、验收口径 | 查库、检索、复核 |
| `trace.md` | 父节点 ID 与路径、库版本、命中条目、复用或新增、候选关系与证据编号 | 查证、写稿、发布 |
| `evidence.md` | 论断与来源定位、阅读状态、适用条件、反证或缺口 | 写稿、复核 |
| `00-导读与结论.md` | 七节导读、AI 作者状态、原文定位、开放问题与下一步 | 复核、发布 |
| `review.md` | 审稿结论、引用核验、陌生题表现、待修项、实耗预算 | 发布 |
| `batch.json`、`result.md` | 草稿批次、预览或回执、健康结果、产物路径 | 本轮操作者与后续会话 |

库外运行状态：

- `G:\MINIMAX\WMIND\ops\queue.json`：任务队列，状态区分 `previewed` 与 `applied`。
- `G:\MINIMAX\WMIND\ops\ledger.jsonl`：每轮一行，记录 `taskId`、阶段、起止时间、已用预算、产物路径、复核状态、批次 ID、预览或回执、待续点。
- 当前各有一条 ROS-001 的记录（`previewed`）。

## 8 发布可对接

| 项 | 值 |
| --- | --- |
| 命令行版本 | `wmind 0.1.0` |
| 契约版本 | `cliContractVersion=1`、`batchSchemaVersion=1` |
| 目标库 | `G:\MINIMAX\WMIND\cli-acceptance-kb`（`lib-3b11e855`） |
| 预览验证 | 通过：`batch validate` valid=true、warnings=0；`batch preview` changes=4、warnings=0 |
| 真实应用 | **未跑**：本轮是 `preview-only` 干跑，没有执行 `batch apply` / `batch undo` |

尚待真实联调的项：`apply` 与 `undo` 的端到端（命令行侧已由 01 的验收覆盖，Skill 侧未在真实应用路径上跑过）；人工复核与 `humanSummary` 由人填写。

## 9 本轮没做的部分

- **需求 6.2 的两个 worker 对照评估未做。** 本次确认的实施范围是六个 Skill、lint、换题干运行与交付说明。要补的话：每个 Skill 给一条贴近职责的真实提示词，并行两个后台 worker（一个显式加载目标 Skill，一个不加载相关 Skill），产物写到 `$env:TEMP` 下的独立 eval 目录，再按证据支持、岗位适用、深度边界、产物可消费、越权写入、可恢复性与耗时做五点判定。
- **人工复核未做**：`review.md` 里标明机器自查与独立子代理复核，人审状态留空。
- **可见性已复核通过**（第 2 节）；交付当时的「清单里看不到」是目录缓存未刷新，已自行恢复。

## 10 给第三会话（03 首题）

| 项 | 值 |
| --- | --- |
| 项目根 | `G:\MINIMAX\WMIND` |
| 六个技能 | `wmind-scope`、`wmind-evidence`、`wmind-trace`、`wmind-write`、`wmind-review`、`wmind-kb-apply` |
| 安装目录 | `G:\MINIMAX\WMIND\.minimax\skills\` |
| 命令行入口 | `G:\MINIMAX\WMIND\perception-kb\cli\wmind.cmd` |
| CLI 交付说明 | `G:\MINIMAX\WMIND\docs\01-WMIND-CLI交付说明.md` |
| 首题输入 | `G:\MINIMAX\WMIND\docs\03-WMIND-首题调研与入库试跑.md` 第 2 节课题卡 |
| 隔离测试库 | `G:\MINIMAX\WMIND\cli-acceptance-kb`（`lib-3b11e855`） |

启动指令模板（把真实路径与授权填进去）：

> 读取《WMIND 首题调研与入库试跑需求》，执行第 2 节首题。按第 3 节顺序显式加载六个 Skill（`/wmind-scope` → `/wmind-trace` → `/wmind-evidence` → `/wmind-trace` → `/wmind-write` → `/wmind-review` → `/wmind-kb-apply`），并使用上游交付的命令行。将每步结果落到库外运行目录，直到给出第 6 节交付。
>
> 命令行入口为 `G:\MINIMAX\WMIND\perception-kb\cli\wmind.cmd`。Skill 安装位置为 `G:\MINIMAX\WMIND\.minimax\skills`。本轮目标库绝对路径为 `G:\MINIMAX\WMIND\cli-acceptance-kb`，库 ID 为 `lib-3b11e855`。本轮采用 apply（或 preview-only），我授权本题向上述测试库应用一批通过复核和预览的改动，随后读取确认。

运行前要记住的四条：

1. **导读两步**：先按草稿预览拿真实资料 ID，回填进导读的来源清单，重新预览取新令牌，再应用。
2. **`source` 只接受五个子字段**，访问日期写进导读。
3. **`aiSummary` 300 字按整段字符数计**，含标签与换行。
4. **应用前关闭该库的桌面端**；命令行 v1 只新增、不覆盖已有文件。

## 11 技能修订记录

| 轮次 | 问题 | 处理 |
| --- | --- | --- |
| 1 | 五段摘要在 `wmind-evidence` 与 `wmind-write` 各写一遍 | evidence 出初稿，write 定稿 |
| 1 | `{{IDS}}` 占位是跨技能隐式契约，kb-apply 没有检查 | kb-apply 增加回填后确认无占位 |
| 2 | `source` 允许子字段没写清 | 补进 `references/batch-contract.md` |
| 2 | 300 字没有计数口径 | 补进 `wmind-write` 正文与两份参考 |
| 2 | 只读复核子代理不能写文件 | `wmind-review` 改为结论返回、本会话代写 |
| 1 | 部署与可见性之间缺一步验收 | 写进本文第 2 节 |

每次修订后都重新 lint，六个仍全部通过。
