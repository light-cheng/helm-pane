# Helm 状态文件 schema（v1.2）

Helm 是 Claude Code 的侧栏 mod，汇总显示多个项目的进度。mod 读不到会话列表，所以 Helm 显示的一切都来自**主控**写下的状态文件：主控写，Helm 只读和渲染。唯一的例外是「问主控」，Helm 会写新问题文件。

本目录内容：

| 文件 | 作用 |
| --- | --- |
| `helm-status.schema.json` | JSON Schema（draft 2020-12），六类文件共用，按 `kind` 分派。v1.0 的三类在状态根目录下；v1.1 新增的三类是自动模式的文件，见第 10 节 |
| `examples/` | 用虚构项目 Inkwell（笔记 App）、Relay（它的同步服务）、Website（它的网站）写的英文示例。`auto/` 相当于 Helm 数据目录下的 `auto/`，其余每个子目录相当于一个状态根目录 |
| `examples/invalid/` | 故意写错的文件，校验时**必须被拒绝**，用来防止 schema 被改松 |

## 1. 文件布局

状态根目录由 mod 配置提供，本文只称作「状态根目录」。下面是根目录里的内容：

```
<状态根目录>/
├── helm.json              主体数据（kind = "status"）
├── current-master.json    现任主控（kind = "current-master"）
└── questions/
    └── q-<UTC 时间>-<随机串>.json   一题一个文件（kind = "question"）
```

| 文件 | 谁写 | 谁读 |
| --- | --- | --- |
| `helm.json` | 只有现任主控 | Helm |
| `current-master.json` | 只有主控（新主控接手时改写） | Helm（发问题前读取收件人）、新主控 |
| `questions/<id>.json` | Helm 创建，状态为 `pending`；主控回答后改为 `answered` | 主控、Helm（显示回答） |

同一时刻每个文件只有一方在写。问题文件虽然有两方会写，但顺序是固定的：Helm 只在创建时写一次，之后只有主控改它。

每个文件都带 `kind` 和 `schemaVersion`，所以拿到任何一个文件，都能单独校验。

## 2. 顶层字段（helm.json）

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `kind` | 是 | 固定为 `"status"` |
| `schemaVersion` | 是 | `"MAJOR.MINOR"`，当前是 `"1.0"`，规则见第 7 节 |
| `updatedAt` | 是 | 主控最后一次完整写入的时间（RFC 3339，带时区）。Helm 用它判断数据是否过期 |
| `writerSessionId` | 是 | 写入这份文件的主控的 sessionId |
| `refreshIntervalSeconds` | 否 | 写入方承诺的刷新间隔（整数秒，10–86400），Helm 可以据此推算过期阈值 |
| `attention` | 是 | 等你处理，跨项目，按数组顺序显示 |
| `projects` | 是 | 项目块，按数组顺序从上到下排列 |

所有时间戳都是 RFC 3339 格式，并且必须带时区。建议统一写 UTC，例如 `2026-03-04T09:30:00Z`；由 Helm 换成本地时间显示。

## 3. 实体与字段

下面按草图从上到下列出。所有对象都设了 `additionalProperties: false`，写入方不能塞入 schema 里没有的字段。

### 3.1 等你处理 `attention[]`

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `id` | 是 | 短 id（小写字母、数字、`.`、`_`、`-`） |
| `type` | 是 | `card`：卡片待用户点；`pr-merge`：PR 等用户「合并」；`decision`：要用户做的决定；`possibly-stuck`：卡住检查升级上来的 |
| `projectId` | 否 | 所属项目。跨项目的事项可以省略 |
| `title` | 是 | 一行能读完 |
| `detail` | 否 | 补充说明 |
| `target` | 是 | 跳转目标，见下 |
| `createdAt` | 是 | 进入列表的时间 |

**跳转目标 `target`**：所有可点击的条目都用同一个结构，二选一：

```json
{ "type": "session", "sessionId": "…" }
{ "type": "url", "url": "https://…" }
```

卡片类条目通常指向会话。Helm 只负责把会话打开，卡片要由用户亲自点或者说「开」，Helm 不会替用户点。PR 类条目通常指向 URL。

### 3.2 项目 `projects[]`

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `id` | 是 | 短 id，供 `attention.projectId`、问题来源引用 |
| `name` | 是 | 显示名 |
| `version` | 否 | 版本字符串，原样显示；还没发布时写 `null` |
| `collapsedByDefault` | 是 | Helm 首次显示时是否折叠。用户在 Helm 里手动折叠或展开后，由 Helm 自己记住，不回写本文件 |
| `repoUrl` | 否 | 仓库链接，或 `null` |
| `masterSessionId` | 否 | 现任项目主控；还没有时写 `null` |
| `features` / `sessions` / `recentChanges` / `issues` | 是 | 都可以是空数组 |

标题行上「空闲 / N 个会话在干活」**由 Helm 计算**：统计 `role = worker` 且 `status` 为 `running`、`waiting` 或 `external` 的会话数，计数为 0 时显示「空闲」；其中有 `waiting` 时改为分开计数，例如「1 个在跑 · 1 个在等」。状态文件不存这个数，以免它和会话列表对不上。

### 3.3 它要解决什么 `features[]`

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `id` | 是 | 短 id |
| `title` | 是 | 这条特性解决的**痛点**，不是笼统的目标 |
| `status` | 是 | `shipped`：已落地；`needs-verification`：做完待验证；`planned`：计划中 |
| `note` | 否 | 行尾的小标签，最长 24 字，比如「Android not retested」 |

**不设进度百分比**。schema 禁止额外字段，所以写入 `progress` 之类的字段会直接校验失败，见 `examples/invalid/feature-with-progress.json`。

### 3.4 会话 `sessions[]`

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `sessionId` | 是 | 会话 id，原样存放，Helm 不解析它的格式 |
| `title` | 是 | 会话标题 |
| `role` | 是 | `project-master` 或 `worker` |
| `masterSessionId` | worker 必填 | 这个 worker 所属的项目主控 |
| `status` | 是 | `running`：在跑；`waiting`：在等待（回合已结束，等主控或用户）；`external`：等外部（CI、审核、第三方）；`stopped`：已停止 |
| `doing` | 否 | 在做什么 |
| `nextDeliverable` | 否 | 下一个交付物 |
| `stoppedAt` | 否 | 最近一次结束回合的时间；`running` 时必须是 `null` 或者不写 |
| `lastActivityAt` | 否 | 最后一次有动作的时间 |
| `stuck` | 否 | 卡住检查记录，只能挂在 worker 上，见 3.7 |

项目主控也要列进来：卡住检查要用到它的 `lastActivityAt`。「谁在干活」区块只显示 `running`、`waiting`、`external` 状态的 worker。`stopped` 的 worker 不显示，除非它带着 `stuck` 记录。

### 3.5 近期优化与修复 `recentChanges[]`

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `date` | 是 | `YYYY-MM-DD` |
| `description` | 是 | 一行描述 |
| `source` | 是 | `pr`：已合并的 PR；`session-report`：会话汇报 |
| `url` | 否 | PR 或其他链接 |
| `sessionId` | 否 | 来源是会话汇报时，写汇报的那个会话 |

Helm 按 `date` 倒序显示，写入方不必排序。保留多少条由主控决定，建议保留最近 14 天或最多 20 条。

### 3.6 Bug 与分歧点 `issues[]`

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `id` | 是 | 短 id，供问题来源引用 |
| `kind` | 是 | `bug`：真 bug，显示红色；`discussion`：待讨论的分歧点，显示紫色，可以一键带去问主控 |
| `title` | 是 | 一行 |
| `detail` | 否 | 背景说明。一键问主控时，Helm 会把它拼进问题里 |
| `url` | 否 | issue 链接等 |
| `createdAt` | 否 | 发现的时间 |

### 3.7 卡住标记 `sessions[].stuck`

这项检查由主控定时执行，只做机械比对，不调用模型。阈值是 10 分钟，属于主控的配置，不写进 schema。

1. **判定**：worker 已停下（`stoppedAt` 不为空，`status` 不是 `running`），项目主控的 `lastActivityAt` 早于 worker 的 `stoppedAt`，并且现在距 `stoppedAt` 已超过 10 分钟。满足这三条，就给 worker 写上 `stuck`，记下 `detectedAt`、`workerStoppedAt`、`masterLastActivityAt`。
2. **提醒一次**：给项目主控发一条提醒，把 `nudged` 设为 `true`，并记下 `nudgedAt`。每个 `stuck` 记录只提醒一次。
3. **升级**：提醒之后，如果项目主控的 `lastActivityAt` 仍然不晚于 `nudgedAt`，并且现在距 `nudgedAt` 已超过 10 分钟，就把 `escalated` 设为 `true`，记下 `escalatedAt`，同时在 `attention` 里加一条 `possibly-stuck`，`target` 指向项目主控，也可以指向 worker。
4. **解除**：项目主控有了新动作，或者 worker 又开始运行，就删掉 `stuck` 字段和对应的 `attention` 条目。

schema 保证状态不自相矛盾：`nudged = true` 时必须有 `nudgedAt`，`escalated = true` 时必须已经 `nudged`。

## 4. 现任主控与换届

`current-master.json` 的字段：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `sessionId` | 是 | 现任主控 |
| `since` | 是 | 接任时间 |
| `previousSessionId` | 否 | 前任，或 `null` |
| `handover` | 否 | `{ startedAt, completedAt }`。`completedAt` 为 `null` 时，Helm 显示「换届中」 |

**新主控接手的步骤**（顺序不能乱）：

1. 原子写入 `current-master.json`：`sessionId` 改成自己，`previousSessionId` 写前任，`handover.completedAt` 写 `null`。从这一刻起，Helm 新发的问题都会送到新主控。
2. 扫描 `questions/`，逐个回答所有 `status = pending` 的问题，不管 `delivery.sentToSessionId` 是谁，也包括 `delivery = null` 的问题。
3. 按自己掌握的情况重写 `helm.json`，`writerSessionId` 写自己。
4. 把 `handover.completedAt` 写成当前时间。

换届期间，Helm 可以通过这些信号判断状态：`handover.completedAt` 为 `null`，或者 `helm.json.writerSessionId` 不等于 `current-master.sessionId`。这时标题处显示「换届中」，数据照常显示。具体见 `examples/handover/`。

## 5. 问主控 `questions/<id>.json`

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `id` | 是 | `q-YYYYMMDDTHHMMSSZ-<4~12 位小写字母或数字>`，与文件名相同（不含 `.json`） |
| `createdAt` | 是 | 提问时间 |
| `text` | 是 | 问题全文。从分歧点带过来的问题，Helm 会把 `title` 和 `detail` 拼进去 |
| `source` | 是 | `{ "type": "input", "projectId"? }` 表示用户从输入框提问；`{ "type": "discussion", "projectId", "issueId" }` 表示从分歧点一键带过来 |
| `status` | 是 | `pending` 或 `answered` |
| `delivery` | 是 | `{ sentToSessionId, sentAt, route? }`，或 `null`（没投出去）。`route`（v1.2 新增，可选）记这次经哪条路径送达：`local` 是按 `local_` id 直接送达；`bridge` 是 local 失败后，经桌面记录里的 Remote Control 地址送达。只记路径，不存 Remote Control 地址本身，因为它每次重连都会变 |
| `answer` | 是 | `pending` 时必须是 `null`；`answered` 时必须是 `{ text, answeredAt, answeredBySessionId }` |

`route` 的两个反例在 `examples/invalid/`：`question-delivery-unknown-route.json`（取值不在枚举里）和 `question-delivery-stores-bridge-id.json`（把 Remote Control 地址存进了文件）。

**流程**：

1. Helm 原子写好问题文件（`pending`）。`delivery` 一律写 `null`，存好文件就算交出去了：现任主控会话里的 Helm 在主控每次开始新一轮时，把待回答问题的摘要（条数、id、每题前 40 个字）附进上下文。Helm 之后仍可能用 `session.send` 发一次作加速，但结果不写回文件。旧版本写下的 `delivery` 对象照样有效，读取方不必区分。
2. 主控回答问题：在会话里回复用户，同时原子改写问题文件，把 `status` 设为 `answered` 并填入 `answer`。
3. Helm 读到 `answered` 后显示回答。已回答的问题保留多久、由谁清理，由主控决定，建议保留 7 天。

## 6. 写入约定与 Helm 的降级显示

### 原子写入

所有写入方都必须先把内容写到**同一目录**下的临时文件（比如 `.helm.json.tmp-<随机串>`），再用 `rename` 覆盖目标文件。同一文件系统内的 rename 是原子操作，所以读取方不会读到写了一半的文件。临时文件名以 `.` 开头，并且不以 `.json` 结尾，Helm 扫描 `questions/` 时会跳过它们。

编码是 UTF-8，不带 BOM。

### Helm 读取时的降级

| 情况 | Helm 的表现 |
| --- | --- |
| 状态根目录或 `helm.json` 不存在 | 显示空状态：「还没有状态文件，等主控写入」，「问主控」照常可用 |
| 读取失败或 JSON 解析失败 | 如果内存里有上一次读成功的数据，继续显示它，同时标「读取失败 · 显示的是 HH:MM 的数据」；没有就显示错误提示。下次定时读取时重试 |
| 校验失败（major 相同） | 同上，继续用上一次成功的数据，并在角落提示「状态文件校验失败」，可展开查看第一条错误 |
| `schemaVersion` 的 major 不认识 | 不渲染主体，提示「状态文件版本 X 需要更新 Helm」 |
| `projects` 为空数组 | 显示「还没有项目」，见 `examples/empty/` |
| 过期：现在 − `updatedAt` > 阈值 | 数据照常显示，整体变灰，并标「数据已 N 分钟未更新」。阈值按 `max(mod 配置的阈值, 3 × refreshIntervalSeconds)` 计算，mod 配置的默认值建议 30 分钟。见 `examples/stale/` |
| 换届中 | 见第 4 节 |
| `current-master.json` 缺失或无效 | 问主控的输入框置灰，提示「找不到现任主控」。问题仍可写成文件（`delivery = null`），等主控接手后处理 |
| 单个问题文件无效 | 跳过这个文件，不影响其他问题 |

## 7. 版本演进

`schemaVersion` 的格式是 `"MAJOR.MINOR"`。

- **MINOR +1**：只做向后兼容的新增，比如新增可选字段、给枚举加值。Helm 遇到 minor 比自己新、major 相同的文件时，改用宽松模式：忽略不认识的字段，不认识的枚举值按兜底样式显示，其余照常渲染。
- **MAJOR +1**：删除或重命名字段、改变字段含义、新增必填字段。旧版 Helm 会提示「需要更新 Helm」。主控升级 major 前，应确认用户的 Helm 已经更新。
- schema 文件本身与 Helm 一起发布。`$id` 目前是占位地址，等公开仓库建好后换成正式地址。

### 版本记录

| 版本 | 内容 |
| --- | --- |
| 1.0 | `status`（helm.json）、`current-master`、`question` |
| 1.1 | 纯新增，v1.0 的规则一条没改，v1.0 的文件原样通过。新增三个 kind：`beacon`（信标）、`stuck-incident`（卡住事件）、`helm-projects`（projects.json），见第 10 节。新增的共用定义：`utcTimestamp`、`absolutePath`、`matchPath` |
| 1.2 | 纯新增：问题文件的 `delivery` 加了可选字段 `route`（`local` / `bridge`），见第 5 节。Helm 写问题文件时写 `"1.2"` |
| 1.3 | 纯新增：`stuck-incident` 的 `masterBeacon` 加了 `dormant`（主控休眠，见 10.2）。`stuck-incident` 这个 kind 保留，但从 1.3 起 Helm 不再写它：卡住检查改为各项目主控自查（设计文档第 3 节）。Helm 写信标时写 `"1.3"`，问题文件仍写 `"1.2"` |

`schemaVersion` 仍然接受任何 `1.x`，所以写着 `"1.0"` 的新 kind 文件也能通过；新写的文件建议写当前版本 `"1.3"`。

## 8. 校验示例

以 `ajv-cli` 为例，在本目录下运行：

```bash
npx -p ajv-cli@5 -p ajv-formats@3 ajv validate --spec=draft2020 -c ajv-formats --strict=true --strict-required=false --all-errors -s helm-status.schema.json -d "examples/full/*.json" -d "examples/auto/**/*.json"
```

`--strict-required=false` 是必须加的：schema 在 `if/then` 里按条件要求字段（比如 worker 必须有 `masterSessionId`），而 ajv 的 strictRequired 规则会把这种写法误判为错误。

`examples/invalid/` 下的每个文件都必须校验失败。

## 9. 隐私

状态文件可能写进私人项目名，但 schema、文档和示例里**不能**出现个人路径、用户名、邮箱、key 或真实项目数据。示例统一用虚构项目 Inkwell、Relay、Website，域名用 `example-org`，会话 id 用全零的占位 UUID。


## 10. 自动模式文件（v1.1 新增）

自动模式下，每个会话里的 Helm 各自上报状态，不需要主控。这三类文件放在 **Helm 数据目录**（`CLAUDE_PLUGIN_DATA`）的 `auto/` 下，不放在状态根目录，也不写进用户项目。设计依据是 `docs/design.md`。

```
<Helm 数据目录>/auto/
├── beacons/b-<sessionId>.json   信标（kind = "beacon"），每个会话一个，只由该会话写
├── stuck/<incidentId>.json      卡住事件（kind = "stuck-incident"），v1.3 起保留、未使用，Helm 不建这个目录
└── projects.json                项目规则（kind = "helm-projects"），用户编辑，Helm 只读
```

三类文件都设了 `additionalProperties: false`：白名单以外的字段一律拒绝。这是隐私边界的一部分：会话内容（prompt、回复、汇报、标题）不能写进这些文件。

这三类新文件的时间都用 `utcTimestamp`，即 RFC 3339 UTC 并精确到秒，形如 `2026-03-05T09:30:00Z`，比 v1.0 的时间格式更严。路径字段要求是绝对路径：以 `/` 开头，或者是 Windows 的盘符路径、UNC 路径。示例里都用 `/home/example/…` 这样的占位路径。

### 10.1 信标 `beacon`

文件名是 `b-<sessionId>.json`，`sessionId` 里 `[A-Za-z0-9_-]` 以外的字符都换成 `_`。

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `kind` / `schemaVersion` | 是 | `"beacon"` / `"1.x"` |
| `sessionId` | 是 | 引擎的会话 id |
| `hostSessionId` | 否 | 桌面的会话 id，深链接和 `session.send` 用它 |
| `isChild` | 否 | 本会话由别的会话派生时写 `true`。拿不到父会话 id，所以只记这个标志 |
| `entrypoint` | 否 | `cli`、`desktop`、`sdk`、`other` |
| `pid` | 否 | 引擎进程 id，整数，≥ 1 |
| `cwd` | 是 | 绝对路径 |
| `git` | 否 | `{ commonDir, topLevel }`，两个都必填，都是绝对路径。不在仓库里时不写 |
| `state` | 是 | `running`：一轮正在跑；`idle`：等输入；`ended`：会话已结束 |
| `startedAt` | 是 | 信标创建时间 |
| `turnStartedAt` / `turnEndedAt` | 否 | 最近一次主循环开始和结束的时间 |
| `lastTurnReason` | 否 | `answer`、`aborted`、`refusal`、`error` |
| `completedTurns` | 是 | 整数，≥ 0 |
| `endedAt` | `state = ended` 时必填 | 结束时间 |
| `endReason` | 否 | `prompt_input_exit`、`clear`、`resume`、`logout`、`other` |
| `heartbeatAt` | 是 | 最近一次心跳 |
| `heartbeatSeconds` | 是 | 承诺的心跳间隔，整数，≥ 15 |
| `helmVersion` | 是 | 写入方 Helm 的版本号 |

`lastActivityAt` 不存：读取时按 `max(turnStartedAt, turnEndedAt, startedAt)` 计算。信标也没有标题字段。示例见 `examples/auto/beacons/`：一个空闲的项目主控、一个在跑的派生 worker、一个只有必填字段的 CLI 会话，以及一个 `/clear` 后结束的会话。

### 10.2 卡住事件 `stuck-incident`

**保留，未使用（v1.3 起）**：卡住检查改为各项目主控自查，判定只用于 Pane 显示和主控自己的 `prompt.submit` 注入，不写事件文件，也没有 `auto/stuck/` 目录和锁。这个 kind 和它的示例留着，以后要做影子比对或跨会话记录时再用。

文件名是 `<incidentId>.json`，`incidentId = <worker 的 sessionId>-<worker.turnEndedAt 的毫秒数>`。字段和 v1.0 的 `sessions[].stuck`（3.7 节）一一对应，另外加了几个自动模式专用的字段。

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `kind` / `schemaVersion` | 是 | `"stuck-incident"` / `"1.x"` |
| `workerSessionId` / `masterSessionId` | 是 | 停下的 worker、收提醒的项目主控 |
| `projectKey` | 是 | 归组得到的项目键，通常是 `git:<commonDir>` 或 `cwd:<cwd>` |
| `detectedAt` / `workerStoppedAt` / `masterLastActivityAt` | 是 | 同 3.7 节 |
| `nudged` / `nudgedAt` | `nudged` 必填 | `nudged = true` 时必须有 `nudgedAt`（时间） |
| `escalated` / `escalatedAt` | `escalated` 必填 | `escalated = true` 时必须有 `escalatedAt`，而且 `nudged` 必须为 `true` |
| `nudgeError` | 否 | 提醒没送达时引擎给的原因，1～80 字 |
| `resolvedAt` | 否 | 事件解除的时间。v1.0 的做法是直接删掉 `stuck` 字段，自动模式则保留文件，24 小时后清理 |
| `mode` | 是 | `on`：正常检查；`shadow`：只记录和比对。`shadow` 时 `nudged` 必须为 `false` |
| `masterBeacon` | 否 | 判定时项目主控信标的情况：`fresh` 表示心跳新鲜；`stale-alive` 表示信标过期但进程还在；`dormant`（1.3 新增）表示主控休眠，改用桌面记录的 `lastActivityAt`。都按设计文档 3.1 的降级规则判定 |

示例见 `examples/auto/stuck/`，按阶段各给一个快照：刚判定、已提醒、已升级、提醒没送达、已解除、影子模式，以及主控休眠时的判定（`dormant-master.json`）。示例的文件名用阶段名，实际的文件名是 `incidentId`。

### 10.3 项目规则 `helm-projects`

`auto/projects.json`，用来改名、合并、隐藏自动归组出的项目。文件无效时整份忽略。

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `kind` / `schemaVersion` | 是 | `"helm-projects"` / `"1.x"` |
| `projects[]` | 是 | 规则列表，可以为空 |
| `projects[].match` | 是 | 至少一条。每条只能写 `git`（commonDir）、`cwd`（目录本身或其下）、`session`（会话 id）三个键中的一个。路径可以写绝对路径或 `~` 开头的路径 |
| `projects[].name` | 否 | 改名 |
| `projects[].version` | 否 | 标题行显示的版本，1～32 字，原样显示 |
| `projects[].statusProjectId` | 否 | 对上 helm.json 里的项目 id |
| `projects[].order` | 否 | 整数，越小越靠前 |
| `projects[].hidden` | 否 | 隐藏这个项目 |
| `projects[].master` | 否 | 手工指定项目主控的会话 id，供卡住检查用 |

`examples/auto/projects.json` 就是设计文档 5.4 节里的那个示例，原样照抄（`schemaVersion` 是 `"1.0"`）。`examples/auto/projects-more.json` 补充演示了 `session` 匹配、`master`、`version`，以及不写 `name` 的规则。

### 10.4 反例

`examples/invalid/` 下，以 `beacon-`、`stuck-incident-`、`helm-projects-` 开头的文件分别是三个新 kind 的反例。它们覆盖了这些情况：信标多出白名单外的字段 `prompt`；信标结束了却没有 `endedAt`；信标的 `state` 不在枚举里；信标的 `cwd` 是相对路径；信标的时间不是 UTC；卡住事件 `escalated` 为真而 `nudged` 为假；`nudged` 为真但没有 `nudgedAt`；`escalated` 为真但没有 `escalatedAt`；影子模式下 `nudged` 为真；`nudgeError` 超过 80 字；`masterBeacon` 不在枚举里（两例）；信标的 `isChild` 不是布尔值；信标的 `heartbeatSeconds` 小于 15；信标多出 `title`；`match` 是空数组；一条 match 写了两个键；`version` 超过 32 字；项目规则多了白名单外的字段。
