# Helm Pane

English | [中文](README.zh-CN.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/header-dark.png">
  <img src="docs/images/header-light.png" alt="Helm Pane: see every Claude Code session, grouped by project, in one pane">
</picture>

Helm Pane is a sidebar pane for your Claude Code sessions.

<sub>Not affiliated with the Kubernetes Helm project.</sub>

It lists every session you have running, grouped by project, and flags a worker that finished while nobody picked up its result.

## Screenshots

The pane in the desktop app, showing the built-in sample data (`/helm demo`). The images follow your light or dark theme.

**The overview: what needs you on top, then one row per project.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/screens/en/dark-overview.png">
  <img src="docs/images/screens/en/light-overview.png" alt="Helm Pane overview: a Needs you list of six items above six project rows with status dots, versions and session counts, then the question box">
</picture>

**Needs you: cards waiting, green PRs, open decisions and a stalled worker, each with a link to its session.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/screens/en/dark-attention.png">
  <img src="docs/images/screens/en/light-attention.png" alt="The Needs you list: six orange items such as a waiting card, two green PRs, two open decisions and a worker that stopped, with Open session links">
</picture>

**An expanded project: what it solves, who is working, recent fixes, bugs and open questions.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/screens/en/dark-project.png">
  <img src="docs/images/screens/en/light-project.png" alt="An expanded project block for Inkwell: goals with progress marks, three working sessions with their deliverables, recent fixes, and a bug and an open question">
</picture>

## Install

At the prompt of a Claude Code terminal session, run:

```
/plugin install helm --marketplace light-cheng/helm-pane
```

Answer `y` to add the marketplace, then pick a scope. User scope is the usual choice.

Or in two steps: `/plugin marketplace add light-cheng/helm-pane`, then `/plugin install helm@helm-pane`.

- **From a shell:** `claude plugin install helm --marketplace light-cheng/helm-pane`
- **In the desktop app:** click **+** next to the prompt box, then **Plugins** → **Add marketplace** → `light-cheng/helm-pane` → **Add plugin**.

Sessions that were already open before you installed Helm show up after you run `/reload-plugins` in each of them.

## Two modes

| | Auto mode (default) | Master mode |
| --- | --- | --- |
| Setup | None | Set `statusRoot` to a folder that holds `helm.json` |
| Where the data comes from | Each session writes a small status file of its own, with state and times only | A file that you, a script or a "master" session keep, in the format of [`schema/README.md`](schema/README.md) |
| What the pane shows | Projects grouped by git repository (or folder), who is running or waiting, and workers that **may be stuck** | All of auto mode, plus what each project is meant to solve, recent changes, bugs and open questions, items that need you, and a box to ask the master session |

**Use auto mode** if you want to see your sessions at a glance and be told when a worker has stopped and its parent session hasn't moved since.

**Use master mode** if you already run a coordinating session, or a script, that can write a status file.

The two modes stack. With `statusRoot` set, the live session state from auto mode is laid over the master's data.

### Stuck check

Helm flags a worker as *may be stuck* when both of these hold:
- the worker has been idle for more than 10 minutes;
- its project master has done nothing since the worker stopped.

Helm has to know who the master is:
- In the desktop app, Helm recognises a session started from another session by itself.
- Otherwise, name the master in `projects.json` (see below).

In the master's own session, Helm adds one line about each of its stuck workers to the master's **next** turn. It never starts a turn by itself.

### Renaming, merging and hiding projects

Run `/helm projects` to see where `projects.json` lives. For example:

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

Each rule matches sessions by one of:
- `git`: the repository's common dir;
- `cwd`: a folder and everything under it;
- `session`: one session id.

A rule can also set:
- `version`;
- `order`;
- `hidden`;
- `statusProjectId`, to match a project in `helm.json`;
- `master`, a session id for the stuck check.

If the file is invalid, Helm ignores all of it and says so in the pane.

## Options

Set options in the plugin's settings page, or with `claude plugin configure helm@helm-pane`.

| Option | Default | Meaning |
| --- | --- | --- |
| `statusRoot` | empty | The folder that holds `helm.json`, `current-master.json` and `questions/` (master mode). Leave it empty for auto mode alone. `~` is expanded |
| `language` | `auto` | `auto`, `en` or `zh`. Sets the language of the pane, the `/helm` replies and the context Helm adds to a master's turn. `en` is always English and `zh` is always Chinese. `auto` looks, in this order, at Claude Code's own `language` setting, then at `LC_ALL`, `LC_MESSAGES` and `LANG` (the first one that is set; `C` and `POSIX` count as unset), and uses English if none of them is set. A value starting with `zh` (or naming Chinese, such as `chinese` or `中文`) gives Chinese; any other value gives English. `auto` does not look at the desktop app's display language, so an app shown in English can still get Chinese here if `LANG` says `zh`. Text from `helm.json` is shown as written |
| `autoMode` | on | Each session writes its own small status file and reads everyone's. When off, Helm neither writes nor reads them |
| `heartbeatSeconds` | 60 | How often a session refreshes its own status file. At least 15 |
| `refreshSeconds` | 30 | How often the pane rereads everything. Between 10 and 600; the settings page keeps it in that range. It times only the pane: whatever writes `helm.json` keeps its own interval |
| `staleMinutes` | 30 | Master mode only. Helm greys the data out once `helm.json` is older than this, or older than 3 × the interval `helm.json` says it refreshes at, whichever is longer |
| `sessionLinkPrefix` | `claude://claude.ai/epitaxy/` | The deep link the **Open** button hands to the operating system, followed by the session id. This is the desktop app's own link format. It is not a documented interface and may change |
| `debug` | off | Developer diagnostics. Leave it off |

## Commands

| Command | What it does |
| --- | --- |
| `/helm` | Opens the pane again. The pane also opens by itself when a session starts |
| `/helm projects` | Prints Helm's build number, where `projects.json` is and whether it is valid, how many sessions are reporting, how many look stuck, and this session's id |

## Privacy

Helm runs entirely on your machine and makes no network requests.

**It writes:**
- **One status file per session** in Helm's own data folder, `$CLAUDE_PLUGIN_DATA/auto/beacons/`, under your Claude Code config folder. A status file holds:
  - the session id and the desktop session id;
  - whether the session was started from another session;
  - the entry point and the process id;
  - the working folder and the git folders;
  - the state (running, idle or ended);
  - when each turn started and ended, and how the last turn ended (answer, aborted, refusal or error);
  - the number of turns;
  - the time of the last heartbeat;
  - Helm's version.

  **It holds no prompts, replies, titles or other session content.** Helm deletes the file 24 hours after the session ends.
- **In master mode only,** a new question file in `statusRoot/questions/` each time you use **Ask the master**.

**It sends:** in master mode, when you ask the master a question, Helm sends the full text of your question to the current master session as a local session message on this machine. Nothing goes over the network. Auto mode never sends anything.

**It reads:**
- **Its own data folder,** plus `helm.json`, `current-master.json` and `questions/*.json` in `statusRoot` when that is set.
- **The desktop app's session records,** when they exist. On macOS they are in `~/Library/Application Support/Claude/claude-code-sessions/…`; on Windows, under `%APPDATA%\Claude` or `%LOCALAPPDATA%\Claude-Data\<package>`. Helm uses them for session titles, which session started which, and whether a session is archived.
  - It keeps only these fields: title, working folder, session ids, archived flag, parent session and last activity time. It drops everything else right after parsing.
  - The account and organization folder names come from environment variables. Helm uses them to build the path and never stores or shows them.
  - This is the app's internal format. If it changes or can't be read, Helm carries on without it.
- **`~/.claude/sessions/<pid>.json`,** but only for the process ids in its own status files, only to tell whether that process is still alive, and only the `status` and `updatedAt` fields.

**It never reads:** conversation transcripts (`*.jsonl`), the text of your prompts or of Claude's replies, credential files, keychains, tokens, or `.env` and `.key` files. Helm checks every path against an allow-list before reading it, and the tests assert this.

**It adds to Claude's context:** only in a session that Helm has verified is the master named in your status files or in `projects.json`, and only on that session's next turn. What it adds is one short summary:
- the number and ids of pending questions, with the first 40 characters of each;
- the names of stuck workers, with how long each has been idle.

**It runs:**
- `git rev-parse`, read-only;
- `mv` / `move` and `rm` / `del`, on its own files only;
- `open` / `xdg-open` / `start`, when you press **Open**.

## Known limitations

- **Dormant sessions.** When the desktop app quits, idle sessions stop. Helm shows them as *dormant* until they run again. While no session is running, nothing checks for stuck workers.
- **No wake-ups.** Helm never wakes a session. A stuck notice reaches a master only when that master starts its next turn.
- **The stuck check depends on the desktop app.** Session titles and the "who started whom" link come from the desktop app's session records. CLI-only users and Linux users don't get them: their sessions show as `<project> · <last 6 characters of the id>`, and the stuck check works only for masters named in `projects.json`.
- **Windows is untested.** Linux has no desktop app, so the **Open** button does nothing useful there.
- **Some sessions don't report.** `claude -p` runs and hosted (cloud) sessions don't report. After `/clear`, a session gets a new id and a new status file.

## Development

```
claude plugin validate .
claude plugin test .
```

The tests can't read the disk, so they read generated copies:
- After changing anything in `schema/` or `fixtures/`, run `node scripts/gen-schema-examples.mjs` to regenerate `hooks/schema-examples.ts`.
- After changing anything under `hooks/`, run `node scripts/gen-source-text.mjs` to regenerate `hooks/source-text.ts`. A test reads it to check that no file except `hooks/i18n.ts` contains Chinese text.

The app's plugin settings page shows the `userConfig` from the copy of `plugin.json` made at install time (`~/.claude/plugins/cache/helm-pane/helm/<version>/`). For a marketplace that is a folder, `claude plugin update` only makes a new copy when `version` in `plugin.json` changed; with the same version it says the plugin is read from its folder and leaves the copy alone. So after adding or changing an option, bump `version`, then:

```bash
claude plugin update helm@helm-pane
```

Quit the desktop app fully (Cmd+Q) and open it again. Helm's plugin settings page should now list all 8 options, Language among them. Options you set before are kept: they are stored in `~/.claude/settings.json` under `pluginConfigs["helm@helm-pane"]`, which doesn't depend on the version. To check the copy without changing anything:

```bash
grep -c '"language"' ~/.claude/plugins/cache/helm-pane/helm/*/.claude-plugin/plugin.json
```

The copy for the new version should print 1. If the page still shows the old options, check that `installPath` for `helm@helm-pane` in `~/.claude/plugins/installed_plugins.json` points at the new version's folder, and run `claude plugin list` to see which version and folder are on record. Don't uninstall and reinstall to fix it: that can clear the options you set and Helm's data. In the meantime, `claude plugin configure helm@helm-pane` lists and sets every option.

Design notes are in [`docs/design.md`](docs/design.md).

## License

MIT. See [LICENSE](LICENSE).
