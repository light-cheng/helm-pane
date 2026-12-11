# Changelog

All notable changes to Helm Pane are listed here. Versions follow [Semantic Versioning](https://semver.org/). English first; [中文](#中文) follows.

## 0.1.7

Fixes for a group of problems reported on Windows (issue #1), plus a few pane and language fixes.

- Session titles and parent links on Windows: Helm Pane now also looks for the desktop app's session records where the packaged Windows app keeps them (`%LOCALAPPDATA%\Claude-Data\…\claude-code-sessions`). Where they can be read, titles, parent sessions and the stuck check work again; where they cannot, a session shows as a short project name plus the last six characters of its id instead of a long path. With Diagnostics on, `/helm projects` says when the records are unavailable.
- Windows paths are compared with backslashes, drive-letter case and trailing separators ignored, so sessions on `C:\dev\app` and `c:/dev/app` land in the same project. The automatic project of such sessions gets a new id once, so a folded project may open again once.
- Narrow pane: a long project name is cut off with an ellipsis on one line instead of running out of the card, the version and counts wrap onto the next line, and a long path in a session title breaks at its separators.
- Fold a project or section by clicking its whole title line (arrow, dot, name, version or counts), not only the small arrow. Screen readers now hear "Expand <project>" / "Collapse <project>" instead of just ▾ or ▸; the second button on the row now reads only the version and counts, not the project name again.
- The project summary tells running from waiting: "1 running · 1 external · 1 waiting" (a kind with none is left out) instead of calling every live session "working".
- Without a status folder (`statusRoot`), the pane no longer shows a question box that cannot send; it says that no status folder is set and how to set one. `/helm demo` keeps the box.
- The "Open" links are no longer dimmed, so they are readable on the light theme.
- Settings: the `language` description now says what `en`, `zh` and `auto` do, and that `auto` does not follow the desktop app's display language. The README explains the same.
- Chinese pane: the description of the `/helm` command was in English; it is Chinese now. Tests now check that an English pane has no Chinese and a Chinese pane has no untranslated Helm text.
- The sample data has a long project name and a Windows-style session path, to try the narrow pane with.

Not yet checked on a real Windows machine: the Windows record location, drive-letter paths and the narrow pane there.

## 0.1.6

First public release.

- A plugin icon (a window with Helm's pane docked on the right) for the plugin listing, and README header images for light and dark themes.
- The plugin shows as "Helm Pane" (`displayName`); its id, the `/helm` command and its folders stay `helm`.
- The settings page gives every option a title and description in English and Chinese, and the plugin description is shorter and in both languages.
- The pane title, the `/helm` replies and the context Helm adds to a master's turn say "Helm Pane" in both languages (for example `Helm Pane: …`, `[Helm Pane question …]`).

### Pane
- A side pane that lists your Claude Code sessions grouped by project, with who is running, who is waiting and since when.
- Light and dark themes, folding per project and per section, and links that open a session in the desktop app.
- Chinese and English, following Claude Code's language setting or the `language` option.
- The pane rereads its data every 30 seconds by default (`refreshSeconds`, 10 to 600 on the settings page).
- `/helm demo` (with the Diagnostics option on) shows the shipped sample data, even when a status folder is set, with no live sessions laid over it; questions asked meanwhile go nowhere.

### Auto mode (on by default)
- Each session writes a small status file of its own (a beacon) into Helm's data folder: state and times only, never prompts, answers, titles or transcripts.
- Sessions are grouped by git repository (worktrees included), then by folder, and follow the spawn chain of desktop sessions.
- A session is shown as running, waiting, unknown (no recent heartbeat) or dormant (the desktop app quit). Only live sessions hold a project up: a project whose sessions have all ended, died or been archived is not shown.
- Old beacons are cleaned up 24 hours after their session ends.
- `projects.json` renames, merges, orders, versions and hides projects, and can name a project's master. `/helm projects` prints where it lives.

### Stuck check
- Flags a worker that has been idle for more than 10 minutes while its master has done nothing since.
- Skips a worker the person stopped, a coordinator waiting on its own children, and any case Helm cannot be sure about.
- In the master's own session, adds one line per stuck worker to the master's next turn. Helm never starts a turn or sends a message by itself.

### Master mode
- Set `statusRoot` to a folder with `helm.json` (format in `schema/README.md`) to show what each project is meant to solve, recent changes, bugs, items that need you and open questions.
- `helm.json` may declare a refresh interval (`refreshIntervalSeconds`) as short as 10 seconds.
- Ask the master: type a question in the pane; Helm writes it to `questions/` and the master sees it at its next turn.
- Live state from auto mode is laid over the master's data.

### Safety
- Reads only Helm's own files, one desktop session record by name and one process file by number. Never reads credentials, keys or transcripts.
- Makes no network requests.

---

## 中文

Helm Pane 的重要改动都记在这里，版本号遵循[语义化版本](https://semver.org/lang/zh-CN/)。

### 0.1.7

修复在 Windows 上报告的一组问题（issue #1），并补了几处 Pane 和语言上的问题。

- Windows 上的会话标题和父会话：Helm Pane 现在也会去 Windows 打包版桌面 app 存放会话记录的位置找（`%LOCALAPPDATA%\Claude-Data\…\claude-code-sessions`）。读得到的话，标题、父会话关系和卡住检查都恢复正常；读不到时，会话显示为「短项目名 + 会话 id 后 6 位」，不再显示一长串路径。打开 Diagnostics 后，`/helm projects` 会提示记录不可用。
- Windows 路径比较时不再区分反斜杠和斜杠、盘符大小写和末尾分隔符，`C:\dev\app` 和 `c:/dev/app` 下的会话归到同一个项目。这类会话自动生成的项目 id 会变一次，已折叠的项目可能重新展开一次。
- 窄栏：过长的项目名在一行内用省略号截断，不再穿出卡片；版本和计数放不下就换到下一行；会话标题里的长路径在分隔符处断开。
- 折叠项目或小节：点整行标题（箭头、圆点、名称、版本或计数）都行，不用只点小箭头。读屏现在读到的是「展开 <项目>」「折叠 <项目>」，不再只是 ▾、▸；行里的第二个按钮现在只读版本号和计数，不再重复项目名。
- 项目汇总把「在跑」和「在等」分开：「1 个在跑 · 1 个等外部 · 1 个在等」（数量为 0 的不显示），不再把所有活着的会话都说成「在干活」。
- 没配状态目录（`statusRoot`）时，Pane 不再显示一个提交不了的提问框，而是说明没设状态目录以及怎么设。`/helm demo` 里提问框照旧。
- 「打开」链接不再变淡，浅色主题下更清楚。
- 设置：`language` 的说明写清了 `en`、`zh`、`auto` 各自的含义，以及 `auto` 不看桌面 app 的显示语言；README 也有同样的说明。
- 中文界面：`/helm` 命令的说明原来是英文，现在是中文。新增测试保证英文界面里没有中文、中文界面里 Helm 自己的文字没有漏译。
- 示例数据里加了一个长项目名和一条 Windows 风格的会话路径，方便试窄栏。

尚未在真正的 Windows 机器上验证：Windows 的记录位置、带盘符的路径，以及窄栏在那里的效果。

### 0.1.6

首次公开发布。

- 插件图标（右侧停靠着 Helm 侧栏的窗口），用在插件列表里；README 头图分浅色、深色两版。
- 插件显示名为「Helm Pane」（`displayName`）；插件 id、`/helm` 命令和各个文件夹仍叫 `helm`。
- 设置页的每个选项都有中英双语的标题和说明；插件描述更短，也是中英双语。
- Pane 标题、`/helm` 的回复，以及 Helm 附加到主控回合里的上下文，在两种语言下都写作「Helm Pane」（例如 `Helm Pane: …`、`[Helm Pane 问主控 …]`）。

#### Pane
- 侧栏 Pane，按项目列出你的 Claude Code 会话：谁在跑，谁在等，从什么时候开始。
- 浅色和深色主题；项目和小节都能折叠；点链接可以在桌面 app 里打开对应会话。
- 中文和英文，跟随 Claude Code 的语言设置，或者用 `language` 选项指定。
- Pane 默认每 30 秒重读一次数据（设置页的 `refreshSeconds`，10 到 600）。
- `/helm demo`（要先打开 Diagnostics 选项）显示自带的示例数据：设置了状态目录也一样，不叠加实时会话；这期间提的问题不会送达。

#### 自动模式（默认开启）
- 每个会话往 Helm 的数据目录里写一个自己的小状态文件（信标）：只有状态和时间，从不写提示词、回答、标题或对话记录。
- 会话按 git 仓库（含 worktree）分组，没有仓库就按文件夹；桌面会话之间的派生关系也会跟上。
- 会话显示为运行中、在等、未知（最近没有心跳）或休眠（桌面 app 已退出）。只有活着的会话才会让项目留在列表里：会话全部结束、退出或归档的项目不再显示。
- 会话结束 24 小时后，旧信标会被清理。
- `projects.json` 可以给项目改名、合并、排序、标版本、隐藏，也可以指定项目的主控会话。`/helm projects` 会显示它的位置。

#### 卡住检查
- 某个 worker 闲了 10 分钟以上，而它的主控从那以后什么都没做，就标出来。
- 跳过这些情况：人手动停下的 worker、在等自己子会话的协调会话，以及 Helm 拿不准的任何情况。
- 在主控自己的会话里，给主控的下一轮加一行，每个卡住的 worker 一行。Helm 从不自己开启一轮，也不替你发消息。

#### 主控模式
- 把 `statusRoot` 设成一个放有 `helm.json` 的文件夹（格式见 `schema/README.md`），Pane 会显示每个项目要解决什么、最近的改动、bug、等你处理的事和未答的问题。
- `helm.json` 可以声明刷新间隔（`refreshIntervalSeconds`），最短 10 秒。
- 问主控：在 Pane 里输入问题，Helm 把它写进 `questions/`，主控在下一轮看到。
- 自动模式的实时状态会叠加在主控的数据上。

#### 安全
- 只读 Helm 自己的文件、按名字读一条桌面会话记录、按编号读一个进程文件。从不读凭据、密钥或对话记录。
- 不发任何网络请求。
