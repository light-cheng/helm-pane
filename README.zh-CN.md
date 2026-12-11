# Helm Pane

[English](README.md) | 中文

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/header-dark.png">
  <img src="docs/images/header-light.png" alt="Helm Pane：在一个侧栏里按项目看到所有 Claude Code 会话">
</picture>

Helm Pane 是给 Claude Code 会话用的侧栏 Pane。

<sub>与 Kubernetes 的 Helm 项目无关</sub>

它按项目列出你开着的所有会话；某个 worker 做完了、却没人接手结果时，它会提醒你。

## 截图

桌面 app 里的 Pane，显示的是内置示例数据（`/helm demo`）。图片会跟随你的浅色或深色主题。

**总览：上面是等你处理的事，下面每个项目一行。**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/screens/zh/dark-overview.png">
  <img src="docs/images/screens/zh/light-overview.png" alt="Helm Pane 总览：上方「等你处理」列了 6 条，下面是 6 个项目行，带状态圆点、版本和会话数，最下面是提问框">
</picture>

**等你处理：等你点的卡片、CI 已绿的 PR、待你拍板的问题和停下的 worker，每条都能跳到对应会话。**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/screens/zh/dark-attention.png">
  <img src="docs/images/screens/zh/light-attention.png" alt="「等你处理」列表：6 条橙色提醒，包括一张等你处理的卡片、两个已绿的 PR、两个待定的决定和一个停下的 worker，每条带「打开会话」链接">
</picture>

**展开的项目块：它要解决什么、谁在干活、近期修复、bug 和待讨论的问题。**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/screens/zh/dark-project.png">
  <img src="docs/images/screens/zh/light-project.png" alt="展开后的 Inkwell 项目块：目标和进度标记、3 个在干活的会话和各自的交付物、近期修复，以及一个 bug 和一个待讨论的问题">
</picture>

## 安装

在 Claude Code 终端会话的提示符里输入：

```
/plugin install helm --marketplace light-cheng/helm-pane
```

按 `y` 添加市场，再选作用域，一般选 user。

也可以分两步：先 `/plugin marketplace add light-cheng/helm-pane`，再 `/plugin install helm@helm-pane`。

- **在 shell 里：**`claude plugin install helm --marketplace light-cheng/helm-pane`
- **在桌面 app 里：**点输入框旁边的 **+**，然后依次点 **Plugins** → **Add marketplace**，填 `light-cheng/helm-pane`，再点 **Add plugin**。

安装前就已经开着的会话，要在里面各执行一次 `/reload-plugins` 才会出现。

## 两种模式

| | 自动模式（默认） | 主控模式 |
| --- | --- | --- |
| 要配置什么 | 不用配置 | 把 `statusRoot` 设成放 `helm.json` 的文件夹 |
| 数据从哪来 | 每个会话自己写一个小状态文件，里面只有状态和时间 | 由你、脚本或「主控」会话维护的文件，格式见 [`schema/README.md`](schema/README.md) |
| Pane 显示什么 | 按 git 仓库（或文件夹）归组的项目、谁在跑、谁在等，以及**可能卡住**的 worker | 自动模式的全部内容，再加上：每个项目要解决什么、近期改动、Bug 与分歧点、等你处理的事项，以及向主控提问的输入框 |

**用自动模式**：你想一眼看清各会话的状态；某个 worker 停下了，而它的上级会话之后一直没动时，希望有人提醒你。

**用主控模式**：你已经有一个负责统筹的会话或脚本，能写状态文件。

两种模式可以叠加：设了 `statusRoot` 以后，自动模式的实时状态会叠加在主控数据上。

### 卡住检查

同时满足下面两条时，Helm 把这个 worker 标为「可能卡住」：
- worker 空闲超过 10 分钟；
- worker 停下之后，它的项目主控没有任何动作。

Helm 需要知道谁是主控：
- 在桌面 app 里，由另一个会话派生出来的会话，Helm 会自动识别；
- 其他情况，在 `projects.json` 里指定 `master`（见下文）。

在主控自己的会话里，Helm 会在主控的**下一轮**附上一句话，说明它手下哪个 worker 卡住了。Helm 从不主动让会话开始新的一轮。

### 改名、合并、隐藏项目

执行 `/helm projects` 可以看到 `projects.json` 的位置。示例：

```json
{
  "kind": "helm-projects",
  "schemaVersion": "1.3",
  "projects": [
    { "name": "Inkwell", "match": [{ "git": "~/code/inkwell/.git" }, { "cwd": "~/notes/inkwell" }], "order": 1 },
    { "name": "Scratch", "match": [{ "cwd": "~/tmp" }], "hidden": true }
  ]
}
```

每条规则按下面三种方式之一匹配会话：
- `git`：仓库的 common dir；
- `cwd`：文件夹本身，以及它下面的所有内容；
- `session`：某一个会话 id。

每条规则还可以写：
- `version`；
- `order`；
- `hidden`；
- `statusProjectId`：对应 `helm.json` 里的项目；
- `master`：会话 id，供卡住检查用。

文件无效时，Helm 会整份忽略，并在 Pane 上提示。

## 配置项

在插件的设置页里设置，或者用 `claude plugin configure helm@helm-pane`。

| 配置项 | 默认值 | 含义 |
| --- | --- | --- |
| `statusRoot` | 空 | 放 `helm.json`、`current-master.json` 和 `questions/` 的文件夹（主控模式）。留空就只用自动模式。支持 `~` |
| `language` | `auto` | 可选 `auto`、`en`、`zh`，决定 Pane、`/helm` 回复，以及 Helm 附进主控上下文的那段文字用什么语言。`en` 始终用英文，`zh` 始终用中文。`auto` 按这个顺序看：先看 Claude Code 自己的 `language` 设置，再看 `LC_ALL`、`LC_MESSAGES`、`LANG`（取第一个有值的，`C` 和 `POSIX` 当作没设），都没有就用英文。值以 `zh` 开头（或写的是中文，比如 `chinese`、`中文`）用中文，其他值一律用英文。`auto` 不看桌面 app 的显示语言：app 显示英文，但 `LANG` 是 `zh_CN.UTF-8`，这里照样是中文。`helm.json` 里的文字原样显示 |
| `autoMode` | 开 | 每个会话写自己的小状态文件，并读取所有会话的。关掉后既不写也不读 |
| `heartbeatSeconds` | 60 | 会话多久刷新一次自己的状态文件，至少 15 |
| `refreshSeconds` | 30 | Pane 多久重新读一次所有数据。范围 10–600，设置页会限制在这个范围内。它只管 Pane 自己，写 `helm.json` 的一方用它自己的间隔 |
| `staleMinutes` | 30 | 只用于主控模式。`helm.json` 超过这个时间没更新，数据就整体变灰；如果 `helm.json` 自己声明的刷新间隔的 3 倍更长，就按那个算 |
| `sessionLinkPrefix` | `claude://claude.ai/epitaxy/` | 「打开」按钮交给系统的深链接前缀，后面接会话 id。这是桌面 app 自己的链接格式，没有公开文档，以后可能会变 |
| `debug` | 关 | 开发诊断，平时保持关闭 |

## 命令

| 命令 | 作用 |
| --- | --- |
| `/helm` | 重新打开 Pane。会话启动时 Pane 也会自动打开 |
| `/helm projects` | 显示 Helm 的构建号、`projects.json` 的位置和是否有效、有几个会话在上报、几个可能卡住，以及本会话的 id |

## 隐私

Helm 只在你的电脑上运行，不联网。

**会写：**
- **每个会话一个状态文件**，放在 Helm 自己的数据目录 `$CLAUDE_PLUGIN_DATA/auto/beacons/` 里，这个目录位于 Claude Code 配置目录下。状态文件包含：
  - 会话 id 和桌面会话 id；
  - 是否由别的会话派生；
  - 入口类型和进程 id；
  - 工作目录和 git 目录；
  - 状态（在跑、空闲或已结束）；
  - 每一轮的开始和结束时间，以及上一轮怎么结束的（正常回答、中止、拒绝或出错）；
  - 轮数；
  - 最近一次心跳的时间；
  - Helm 的版本。

  **不写 prompt、回复、标题或任何会话内容。**会话结束 24 小时后，Helm 会删掉这个文件。
- **只在主控模式下：**你每用一次「问主控」，Helm 就在 `statusRoot/questions/` 里新建一个问题文件。

**会发送：**主控模式下，你向主控提问时，Helm 会把问题原文通过本机的会话消息发给现任主控会话，不经过网络。自动模式什么都不发。

**会读：**
- **自己的数据目录。**配了 `statusRoot` 时，还读其中的 `helm.json`、`current-master.json` 和 `questions/*.json`。
- **桌面 app 的会话记录**，存在时才读。macOS 上在 `~/Library/Application Support/Claude/claude-code-sessions/…`，Windows 上在 `%APPDATA%\Claude` 或 `%LOCALAPPDATA%\Claude-Data\<包名>` 下面。Helm 用它们拿会话标题、谁派生了谁、会话是否已归档。
  - 只保留这些字段：标题、工作目录、会话 id、归档标记、父会话、最后活动时间。其余字段解析后立即丢弃。
  - 账户和组织的目录名来自环境变量，只用来拼路径，不保存，也不显示。
  - 这是 app 的内部格式，格式变了或者读不到时，Helm 不用它也能照常运行。
- **`~/.claude/sessions/<pid>.json`**：只读自己状态文件里记录的那几个进程 id 对应的文件，只用来判断进程是否还在，而且只取 `status` 和 `updatedAt` 两个字段。

**绝不读：**会话记录（`*.jsonl`）、你的 prompt 和 Claude 回复的正文、凭据文件、钥匙串、token，以及 `.env` 和 `.key` 文件。每次读取前，Helm 都会拿白名单检查路径，测试里也有断言。

**会给 Claude 附加的上下文：**只在 Helm 核对过身份、确实是状态文件或 `projects.json` 里指定的主控的会话里附加，并且只在这个会话的下一轮附加。附加的是一段简短摘要：
- 待回答问题的条数、id，以及每题的前 40 个字；
- 卡住的 worker 名字，以及各自停了多久。

**会运行的外部命令：**
- `git rev-parse`（只读）；
- `mv` / `move`、`rm` / `del`，只对自己的文件；
- `open` / `xdg-open` / `start`，在你点「打开」时运行。

## 已知限制

- **休眠：**桌面 app 退出后，空闲会话就停了，Helm 把它们显示为「休眠」，直到它们再次运行。没有任何会话在跑时，也没有人做卡住检查。
- **不唤醒会话：**Helm 不会唤醒会话。卡住提示要等主控自己开始下一轮时才会被看到。
- **卡住检查依赖桌面 app：**会话标题和「谁派生了谁」都来自桌面 app 的会话记录。只用 CLI 或在 Linux 上的用户拿不到这些信息：标题显示为「<项目> · <id 末 6 位>」，卡住检查也只对 `projects.json` 里指定的主控有效。
- **Windows 没有实测过。**Linux 没有桌面 app，所以「打开」按钮在 Linux 上没有作用。
- **有些会话不上报：**`claude -p` 和托管（云端）会话不上报。执行 `/clear` 之后，会话会换一个新 id，也会换一个新的状态文件。

## 开发

```
claude plugin validate .
claude plugin test .
```

测试读不了磁盘，所以读的是生成出来的副本：
- 改了 `schema/` 或 `fixtures/` 之后，执行 `node scripts/gen-schema-examples.mjs`，重新生成 `hooks/schema-examples.ts`。
- 改了 `hooks/` 下的文件之后，执行 `node scripts/gen-source-text.mjs`，重新生成 `hooks/source-text.ts`。有一个测试会读它，检查除 `hooks/i18n.ts` 以外的文件里都没有中文。

桌面 app 的插件设置页显示的选项，来自安装时拷贝的那份 `plugin.json`（`~/.claude/plugins/cache/helm-pane/helm/<version>/`）。市场是本地文件夹时，只有 `plugin.json` 的 `version` 变了，`claude plugin update` 才会重新拷贝；版本号不变，它只提示插件直接从文件夹读取，不动那份副本。所以新增或改动 `userConfig` 以后，先把 `version` 升一级，再执行：

```bash
claude plugin update helm@helm-pane
```

然后用 Cmd+Q 完全退出桌面 app，再重新打开。Helm 的插件设置页里应当能看到全部 8 个选项，其中有 Language。之前设过的选项会保留：它们存在 `~/.claude/settings.json` 的 `pluginConfigs["helm@helm-pane"]` 下，跟版本号无关。只读核对副本：

```bash
grep -c '"language"' ~/.claude/plugins/cache/helm-pane/helm/*/.claude-plugin/plugin.json
```

新版本那一份输出 1 就对了。设置页还是旧的话，看 `~/.claude/plugins/installed_plugins.json` 里 `helm@helm-pane` 的 `installPath` 是否已经指向新版本的文件夹，再用 `claude plugin list` 看记录的版本和目录。不要靠卸载重装来解决，那样可能清掉已经设好的选项和 Helm 的数据。在那之前，可以用 `claude plugin configure helm@helm-pane` 查看和设置全部选项。

设计说明见 [`docs/design.md`](docs/design.md)。

## 许可

MIT，见 [LICENSE](LICENSE)。
